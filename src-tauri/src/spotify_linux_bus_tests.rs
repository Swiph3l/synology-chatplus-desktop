use super::*;
use std::{
    process::Command,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

struct Player {
    bus: gio::DBusConnection,
    run: glib::MainLoop,
    worker: Option<thread::JoinHandle<()>>,
    commands: Arc<AtomicUsize>,
    reads: Arc<AtomicUsize>,
}

impl Player {
    fn new(name: &'static str) -> Self {
        let commands = Arc::new(AtomicUsize::new(0));
        let reads = Arc::new(AtomicUsize::new(0));
        let calls = commands.clone();
        let properties_read = reads.clone();
        let (ready, rx) = mpsc::channel();
        let worker = thread::spawn(move || {
            let context = glib::MainContext::new();
            context
                .with_thread_default(|| {
                    let bus = gio::DBusConnection::for_address_sync(
                        &std::env::var("DBUS_SESSION_BUS_ADDRESS").unwrap(),
                        gio::DBusConnectionFlags::AUTHENTICATION_CLIENT
                            | gio::DBusConnectionFlags::MESSAGE_BUS_CONNECTION,
                        None,
                        None::<&gio::Cancellable>,
                    )
                    .unwrap();
                    let xml = gio::DBusNodeInfo::for_xml(
                        r#"<node><interface name="org.mpris.MediaPlayer2.Player">
                    <method name="Pause"/><method name="Next"/>
                    <property name="PlaybackStatus" type="s" access="read"/>
                    <property name="CanControl" type="b" access="read"/>
                    <property name="CanPause" type="b" access="read"/>
                    <property name="CanGoNext" type="b" access="read"/>
                    <property name="Metadata" type="a{sv}" access="read"/>
                </interface></node>"#,
                    )
                    .unwrap();
                    let playing = Arc::new(AtomicBool::new(true));
                    let status = playing.clone();
                    let _registration = bus
                        .register_object(
                            PATH,
                            &xml.lookup_interface(INTERFACE).unwrap(),
                            move |conn, _, _, _, method, _, call| {
                                calls.fetch_add(1, Ordering::Relaxed);
                                if method == "Pause" {
                                    playing.store(false, Ordering::Relaxed);
                                    let update = (
                                        INTERFACE,
                                        Properties::from([(
                                            "PlaybackStatus".into(),
                                            "Paused".to_variant(),
                                        )]),
                                        Vec::<String>::new(),
                                    )
                                        .to_variant();
                                    conn.emit_signal(
                                        None,
                                        PATH,
                                        PROPERTIES,
                                        "PropertiesChanged",
                                        Some(&update),
                                    )
                                    .unwrap();
                                }
                                call.return_value(None);
                            },
                            move |_, _, _, _, property| {
                                properties_read.fetch_add(1, Ordering::Relaxed);
                                match property {
                                    "PlaybackStatus" => if status.load(Ordering::Relaxed) {
                                        "Playing"
                                    } else {
                                        "Paused"
                                    }
                                    .to_variant(),
                                    "CanPause" | "CanControl" => true.to_variant(),
                                    "Metadata" => Properties::from([(
                                        "xesam:title".into(),
                                        "Fixture".to_variant(),
                                    )])
                                    .to_variant(),
                                    _ => false.to_variant(),
                                }
                            },
                            |_, _, _, _, _, _| false,
                        )
                        .unwrap();
                    let reply = call(
                        &bus,
                        DBUS,
                        BUS_PATH,
                        DBUS,
                        "RequestName",
                        Some(&(name, 4u32).to_variant()),
                    )
                    .unwrap();
                    assert_eq!(reply.get::<(u32,)>(), Some((1,)));
                    let run = glib::MainLoop::new(Some(&context), false);
                    ready.send((bus.clone(), run.clone())).unwrap();
                    run.run();
                })
                .unwrap();
        });
        let (bus, run) = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        Self {
            bus,
            run,
            worker: Some(worker),
            commands,
            reads,
        }
    }
}
impl Drop for Player {
    fn drop(&mut self) {
        let _ = self.bus.close_sync(None::<&gio::Cancellable>);
        self.run.quit();
        self.worker.take().unwrap().join().unwrap();
    }
}

#[test]
fn private_mpris_bus_handles_reconnects_permissions_and_unrelated_players() {
    const NAME:&str="spotify_controls::platform::bus_tests::private_mpris_bus_handles_reconnects_permissions_and_unrelated_players";
    // A separate process and bus keep tests from observing the user's media or
    // changing the session bus of concurrently running tests.
    if std::env::var_os("CHATPLUS_TEST_MPRIS_PRIVATE").is_none() {
        let status = Command::new("dbus-run-session")
            .arg("--")
            .arg(std::env::current_exe().unwrap())
            .args(["--exact", NAME, "--nocapture"])
            .env("CHATPLUS_TEST_MPRIS_PRIVATE", "1")
            .status()
            .unwrap();
        assert!(status.success());
        return;
    }
    let unrelated = Player::new("org.mpris.MediaPlayer2.other");
    assert!(!snapshot("music", PlaybackDetail::Track).available);
    let observations = Arc::new(AtomicUsize::new(0));
    let signals = observations.clone();
    let watcher = watch(
        1,
        Arc::new(move || {
            signals.fetch_add(1, Ordering::Relaxed);
        }),
    )
    .unwrap();
    let await_signal = |previous| {
        let start = Instant::now();
        while observations.load(Ordering::Relaxed) == previous {
            glib::MainContext::default().iteration(false);
            assert!(
                start.elapsed() < Duration::from_secs(3),
                "missing player signal"
            );
            thread::sleep(Duration::from_millis(5));
        }
    };
    let player = Player::new(PLAYER);
    await_signal(0);
    let before = observations.load(Ordering::Relaxed);
    let s = snapshot("music", PlaybackDetail::Track);
    assert_eq!(s.title.as_deref(), Some("Fixture"));
    let session = s.session_id.unwrap();
    let send = |action, authorized| {
        control(
            "music",
            &session,
            action,
            PlaybackDetail::Transport,
            &|| authorized,
        )
    };
    assert!(send(PlaybackAction::Pause, false).is_err());
    assert!(send(PlaybackAction::Next, true).is_err());
    assert_eq!(player.commands.load(Ordering::Relaxed), 0);
    assert_eq!(
        send(PlaybackAction::Pause, true).unwrap().state,
        PlaybackState::Paused
    );
    await_signal(before);
    let before = observations.load(Ordering::Relaxed);
    drop(player);
    await_signal(before);
    assert!(!snapshot("music", PlaybackDetail::Track).available);
    let replacement = Player::new(PLAYER);
    assert_ne!(
        snapshot("music", PlaybackDetail::Track)
            .session_id
            .as_deref(),
        Some(session.as_str())
    );
    assert!(send(PlaybackAction::Pause, true).is_err());
    assert_eq!(replacement.commands.load(Ordering::Relaxed), 0);
    assert_eq!(unrelated.commands.load(Ordering::Relaxed), 0);
    assert_eq!(unrelated.reads.load(Ordering::Relaxed), 0);
    drop(watcher);
}
