//! The notification daemon resolves a fixed, app-specific sound name in the user's
//! fallback sound theme. Imported bytes and original filenames stay out of settings.
#[cfg(any(target_os = "linux", test))]
mod wave {
    pub const MAX_BYTES: usize = 1_048_576;

    fn dword(bytes: &[u8]) -> u32 {
        u32::from_le_bytes(bytes.try_into().unwrap())
    }

    fn valid_pcm(fmt: &[u8], data_len: usize) -> bool {
        let word = |bytes: &[u8]| u16::from_le_bytes(bytes.try_into().unwrap());
        let channels = word(&fmt[2..4]);
        let rate = dword(&fmt[4..8]);
        let bits = word(&fmt[14..16]);
        if word(&fmt[..2]) != 1
            || !(1..=2).contains(&channels)
            || !(8000..=48000).contains(&rate)
            || !matches!(bits, 8 | 16)
        {
            return false;
        }
        let frame_bytes = channels * (bits / 8);
        let bytes_per_second = rate * u32::from(frame_bytes);
        word(&fmt[12..14]) == frame_bytes
            && dword(&fmt[8..12]) == bytes_per_second
            && data_len > 0
            && data_len.is_multiple_of(usize::from(frame_bytes))
            && data_len <= bytes_per_second as usize * 10
    }

    pub fn stored_header(header: &[u8; 44], size: u64) -> bool {
        let length = dword(&header[40..44]);
        size <= MAX_BYTES as u64
            && size == 44 + u64::from(length) + u64::from(length % 2)
            && &header[..4] == b"RIFF"
            && u64::from(dword(&header[4..8])) == size - 8
            && &header[8..20] == b"WAVEfmt \x10\0\0\0"
            && &header[36..40] == b"data"
            && valid_pcm(&header[20..36], length as usize)
    }

    /// Keep PCM audio only. Discard optional file metadata, including source names.
    pub fn clean(input: &[u8]) -> Option<Vec<u8>> {
        if !(44..=MAX_BYTES).contains(&input.len())
            || &input[..4] != b"RIFF"
            || dword(&input[4..8]) as usize != input.len() - 8
            || &input[8..12] != b"WAVE"
        {
            return None;
        }
        let mut chunks = &input[12..];
        let (mut format, mut samples) = (None, None);
        while !chunks.is_empty() {
            let header = chunks.get(..8)?;
            let length = usize::try_from(dword(&header[4..8])).ok()?;
            let content = chunks.get(8..8_usize.checked_add(length)?)?;
            match &header[..4] {
                b"fmt " if format.is_none() => format = Some(content.get(..16)?),
                b"data" if samples.is_none() => samples = Some(content),
                b"fmt " | b"data" => return None,
                _ => {}
            }
            chunks = chunks.get(8 + length + (length % 2)..)?;
        }
        let (fmt, data) = (format?, samples?);
        if !valid_pcm(fmt, data.len()) {
            return None;
        }
        let size = data.len() + (data.len() % 2);
        let mut output = Vec::with_capacity(44 + size);
        output.extend_from_slice(b"RIFF");
        output.extend_from_slice(&(36 + size as u32).to_le_bytes());
        output.extend_from_slice(b"WAVEfmt \x10\0\0\0");
        output.extend_from_slice(fmt);
        output.extend_from_slice(b"data");
        output.extend_from_slice(&(data.len() as u32).to_le_bytes());
        output.extend_from_slice(data);
        output.resize(44 + size, 0);
        Some(output)
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use std::{
        fs,
        io::{self, Read, Write},
        os::unix::fs::OpenOptionsExt,
        path::{Path, PathBuf},
        time::SystemTime,
    };
    use tauri::Manager;
    use webkit2gtk::gio;

    fn sound_name(app: &tauri::AppHandle) -> String {
        format!("{}-message", app.config().identifier)
    }
    fn path(app: &tauri::AppHandle) -> Option<PathBuf> {
        Some(
            app.path()
                .data_dir()
                .ok()?
                .join("sounds/freedesktop/stereo")
                .join(format!("{}.wav", sound_name(app))),
        )
    }
    fn available() -> bool {
        let result =
            gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).and_then(|bus| {
                bus.call_sync(
                    Some("org.freedesktop.Notifications"),
                    "/org/freedesktop/Notifications",
                    "org.freedesktop.Notifications",
                    "GetCapabilities",
                    None,
                    None,
                    gio::DBusCallFlags::NONE,
                    1000,
                    gio::Cancellable::NONE,
                )
            });
        result
            .ok()
            .and_then(|value| value.get::<(Vec<String>,)>())
            .is_some_and(|(caps,)| caps.iter().any(|cap| cap == "sound"))
    }
    pub fn status(app: &tauri::AppHandle) -> Option<bool> {
        if !available() {
            return None;
        }
        path(app).map(|p| installed(&p))
    }
    fn installed(path: &Path) -> bool {
        let Ok(mut file) = fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW)
            .open(path)
        else {
            return false;
        };
        let Ok(meta) = file.metadata() else {
            return false;
        };
        let mut header = [0; 44];
        meta.is_file()
            && file.read_exact(&mut header).is_ok()
            && super::wave::stored_header(&header, meta.len())
    }
    pub fn playback(app: &tauri::AppHandle) -> String {
        if path(app).is_some_and(|p| installed(&p)) {
            sound_name(app)
        } else {
            "message-new-instant".to_owned()
        }
    }
    pub fn update(app: &tauri::AppHandle, bytes: Option<Vec<u8>>) -> Result<bool, ()> {
        let destination = path(app).ok_or(())?;
        if !available() {
            return Err(());
        }
        if let Some(bytes) = bytes {
            let audio = super::wave::clean(&bytes).ok_or(())?;
            replace(&destination, &audio).map_err(|_| ())?;
        } else if let Err(error) = fs::remove_file(&destination) {
            if error.kind() != io::ErrorKind::NotFound {
                return Err(());
            }
        }
        // Sound-theme caches observe the theme directory's own modification time.
        if let Some(theme) = destination.parent().and_then(Path::parent) {
            if let Ok(directory) = fs::File::open(theme) {
                let _ = directory.set_modified(SystemTime::now());
            }
        }
        Ok(installed(&destination))
    }
    fn replace(destination: &Path, audio: &[u8]) -> io::Result<()> {
        let parent = destination.parent().unwrap();
        fs::create_dir_all(parent)?;
        let nonce = getrandom::u64().map_err(io::Error::other)?;
        let temporary = destination.with_extension(format!("{nonce:016x}.tmp"));
        let mut output = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(&temporary)?;
        let result = output
            .write_all(audio)
            .and_then(|()| output.sync_all())
            .and_then(|()| fs::rename(&temporary, destination));
        if result.is_err() {
            let _ = fs::remove_file(temporary);
        }
        result
    }
}

#[cfg(target_os = "linux")]
pub use platform::{playback, status, update};
#[cfg(target_os = "linux")]
pub use wave::MAX_BYTES;

#[cfg(test)]
mod tests {
    use super::wave::{clean, MAX_BYTES};

    fn fixture() -> Vec<u8> {
        let mut bytes = b"RIFF\x26\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data\x02\0\0\0\x05\0".to_vec();
        assert_eq!(clean(&bytes), Some(bytes.clone()));
        bytes.extend_from_slice(b"LIST\x06\0\0\0secret");
        bytes[4] += 14;
        bytes
    }
    #[test]
    fn accepts_pcm_and_strips_unrelated_chunks() {
        let bytes = fixture();
        let result = clean(&bytes).unwrap();
        assert_eq!(result.len(), 46);
        let header = result.first_chunk::<44>().unwrap();
        assert!(super::wave::stored_header(header, 46));
        assert!(!super::wave::stored_header(header, 45));
        assert!(!super::wave::stored_header(
            bytes.first_chunk::<44>().unwrap(),
            bytes.len() as u64
        ));
        assert_eq!(result.last_chunk::<2>().unwrap(), &[5, 0]);
    }
    #[test]
    fn rejects_truncated_oversized_compressed_or_misaligned_audio() {
        let bytes = fixture();
        assert!(clean(&bytes[1..]).is_none());
        assert!(clean(&vec![0; MAX_BYTES + 1]).is_none());
        for (index, bad) in [(16, 255), (20, 3), (22, 12), (28, 17), (32, 0), (40, 1)] {
            let mut input = bytes.clone();
            input[index] = bad;
            assert!(clean(&input).is_none());
        }
    }
}
