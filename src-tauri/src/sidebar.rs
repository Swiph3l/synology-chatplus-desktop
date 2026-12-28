use crate::providers::ServiceConfig;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Shortcut {
    #[default]
    PrimaryK,
    PrimaryShiftK,
    Off,
}

impl Shortcut {
    pub fn accelerator(self) -> Option<&'static str> {
        match self {
            Self::PrimaryK => Some("CmdOrCtrl+K"),
            Self::PrimaryShiftK => Some("CmdOrCtrl+Shift+K"),
            Self::Off => None,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Entry {
    workspace: String,
    group: String,
    icon: String,
    pinned: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Sidebar {
    expanded: bool,
    width: u16,
    unread_only: bool,
    workspace: String,
    collapsed: Vec<String>,
    entries: BTreeMap<String, Entry>,
    pub shortcut: Shortcut,
}

impl Default for Sidebar {
    fn default() -> Self {
        Self {
            expanded: false,
            width: 240,
            unread_only: false,
            workspace: String::new(),
            collapsed: Vec::new(),
            entries: BTreeMap::new(),
            shortcut: Shortcut::default(),
        }
    }
}

fn label(value: &str, limit: usize) -> bool {
    value.trim() == value && value.chars().count() <= limit && !value.chars().any(char::is_control)
}

impl Sidebar {
    pub fn reveal_workspace(&mut self, id: &str) -> bool {
        let destination = self
            .entries
            .get(id)
            .map(|entry| entry.workspace.as_str())
            .unwrap_or_default();
        if self.workspace.is_empty() || self.workspace == destination {
            return false;
        }
        self.workspace = destination.to_owned();
        true
    }

    pub(crate) fn initial_width(&self) -> u16 {
        if self.expanded {
            self.width
        } else {
            56
        }
    }

    pub fn validate(&self, services: &[ServiceConfig]) -> Result<(), String> {
        let groups: HashSet<_> = self.collapsed.iter().collect();
        if !(180..=360).contains(&self.width)
            || !label(&self.workspace, 40)
            || self.entries.len() > 12
            || self.collapsed.len() > 12
            || groups.len() != self.collapsed.len()
            || self.collapsed.iter().any(|g| g.is_empty() || !label(g, 40))
            || self.entries.iter().any(|(id, entry)| {
                !services.iter().any(|service| &service.id == id)
                    || !label(&entry.workspace, 40)
                    || !label(&entry.group, 40)
                    || !label(&entry.icon, 4)
            })
        {
            return Err("Invalid sidebar preferences.".into());
        }
        Ok(())
    }

    pub fn retain_configured(&mut self, services: &[ServiceConfig]) {
        self.entries
            .retain(|id, _| services.iter().any(|service| &service.id == id));
        self.collapsed
            .retain(|group| self.entries.values().any(|entry| &entry.group == group));
        // Disabled accounts keep their organization for re-enabling, but
        // only enabled accounts can supply a selectable workspace in the rail.
        if !self.workspace.is_empty()
            && !services.iter().any(|service| {
                service.enabled
                    && self
                        .entries
                        .get(&service.id)
                        .is_some_and(|entry| entry.workspace == self.workspace)
            })
        {
            self.workspace.clear();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn old_profiles_start_compact_and_shortcuts_are_allowlisted() {
        let settings: crate::state::Settings = serde_json::from_str("{}").unwrap();
        assert_eq!(settings.sidebar, Sidebar::default());
        assert_eq!(settings.sidebar.shortcut.accelerator(), Some("CmdOrCtrl+K"));
        assert!(serde_json::from_str::<Shortcut>("\"primary-r\"").is_err());
    }
    #[test]
    fn activation_reveals_other_or_unassigned_workspace_and_preserves_all_filter() {
        let mut sidebar = Sidebar::default();
        sidebar.entries.insert(
            "work".into(),
            Entry {
                workspace: "Office".into(),
                ..Default::default()
            },
        );
        assert!(!sidebar.reveal_workspace("work"));
        assert_eq!(sidebar.workspace, "");
        sidebar.workspace = "Home".into();
        assert!(sidebar.reveal_workspace("work"));
        assert_eq!(sidebar.workspace, "Office");
        assert!(!sidebar.reveal_workspace("work"));
        assert!(sidebar.reveal_workspace("unassigned"));
        assert_eq!(sidebar.workspace, "");
    }

    #[test]
    fn invalid_sizes_text_and_stale_instances_are_rejected() {
        let mut sidebar = Sidebar {
            width: 361,
            ..Sidebar::default()
        };
        assert!(sidebar.validate(&[]).is_err());
        sidebar.width = 180;
        sidebar.collapsed = vec!["a".into(), "a".into()];
        assert!(sidebar.validate(&[]).is_err());
        sidebar.collapsed.clear();
        sidebar.entries.insert("removed".into(), Entry::default());
        assert!(sidebar.validate(&[]).is_err());
        sidebar.retain_configured(&[]);
        assert!(sidebar.validate(&[]).is_ok());
        assert!(!label("a\nb", 40));
        assert!(label("🔵", 4));
    }
}
