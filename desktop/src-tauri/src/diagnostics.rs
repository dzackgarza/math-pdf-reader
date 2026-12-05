use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use gtk::prelude::*;
use gtk::{gio, glib};
use serde::Deserialize;
use tauri::{Listener, WebviewWindow};
use webkit2gtk::{SettingsExt, WebViewExt};

const KEPT_RUNS: usize = 30;
const PROBE_EVERY: Duration = Duration::from_secs(300);
const PROBE_WAIT: Duration = Duration::from_secs(5);

macro_rules! diag {
    ($($arg:tt)*) => { eprintln!("diag: {}", format_args!($($arg)*)) };
}

fn log_dir() -> io::Result<PathBuf> {
    let state = match std::env::var_os("XDG_STATE_HOME") {
        Some(state) if !state.is_empty() => PathBuf::from(state),
        _ => std::env::home_dir()
            .ok_or_else(|| io::Error::other("HOME is not set"))?
            .join(".local/state"),
    };
    Ok(state.join("pdf-bucket/logs"))
}

fn prune(dir: &PathBuf) -> io::Result<()> {
    let mut runs = fs::read_dir(dir)?
        .map(|entry| entry.map(|entry| entry.path()))
        .collect::<io::Result<Vec<_>>>()?;
    runs.retain(|path| path.extension().is_some_and(|extension| extension == "log"));
    runs.sort();
    let surplus = runs.len().saturating_sub(KEPT_RUNS - 1);
    for old in &runs[..surplus] {
        fs::remove_file(old)?;
    }
    Ok(())
}

fn timestamp() -> String {
    chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, false)
}

pub fn record() -> io::Result<PathBuf> {
    let dir = log_dir()?;
    fs::create_dir_all(&dir)?;
    prune(&dir)?;
    let path = dir.join(format!("{}-{}.log", timestamp(), std::process::id()));
    let mut file = File::create_new(&path)?;
    let mut console = File::from(nix::unistd::dup(io::stderr())?);
    let (reader, writer) = io::pipe()?;
    nix::unistd::dup2_stderr(&writer)?;
    nix::unistd::dup2_stdout(&writer)?;
    drop(writer);
    std::thread::Builder::new()
        .name("log".into())
        .spawn(move || {
            for line in BufReader::new(reader).split(b'\n') {
                let line = line.expect("the stderr pipe is readable");
                console
                    .write_all(&[line.as_slice(), b"\n"].concat())
                    .expect("the original stderr is writable");
                writeln!(file, "{} {}", timestamp(), String::from_utf8_lossy(&line))
                    .expect("the log file is writable");
            }
        })?;
    diag!(
        "start pid={} log={} env={:?}",
        std::process::id(),
        path.display(),
        std::env::vars()
            .filter(|(name, _)| [
                "WEBKIT_",
                "GDK_",
                "GSK_",
                "WAYLAND_",
                "XDG_SESSION",
                "LIBGL_",
                "MESA_"
            ]
            .iter()
            .any(|prefix| name.starts_with(prefix)))
            .collect::<Vec<_>>()
    );
    Ok(path)
}

#[derive(Deserialize)]
struct PageReport {
    kind: String,
    id: Option<u64>,
}

#[derive(Default)]
struct Probes {
    asked: AtomicU64,
    answered: AtomicU64,
    framed: AtomicU64,
}

fn widget_state(name: &str, widget: &impl IsA<gtk::Widget>) -> String {
    let allocation = widget.allocation();
    format!(
        "{name}: mapped={} visible={} realized={} size={}x{} scale={}",
        widget.is_mapped(),
        widget.is_visible(),
        widget.is_realized(),
        allocation.width(),
        allocation.height(),
        widget.scale_factor()
    )
}

fn probe(window: &WebviewWindow, webview: &webkit2gtk::WebView, probes: &Arc<Probes>, why: &str) {
    let id = probes.asked.fetch_add(1, Ordering::SeqCst) + 1;
    let toplevel = webview.toplevel();
    diag!(
        "probe {id} ({why}): web process responsive={}; {}; {}",
        webview.is_web_process_responsive(),
        widget_state("webview", webview),
        toplevel.map_or_else(
            || "no toplevel".to_string(),
            |top| widget_state("window", &top)
        )
    );
    if let Err(error) = window.eval(format!("window.__bucketDiagnostics?.probe({id})")) {
        diag!("probe {id}: could not be sent to the page: {error}");
    }
    let probes = Arc::clone(probes);
    glib::timeout_add_local_once(PROBE_WAIT, move || {
        let answered = probes.answered.load(Ordering::SeqCst) >= id;
        let framed = probes.framed.load(Ordering::SeqCst) >= id;
        if !(answered && framed) {
            diag!(
                "probe {id}: after {}s the page answered={answered} drew a frame={framed}",
                PROBE_WAIT.as_secs()
            );
        }
    });
}

pub fn attach(window: &WebviewWindow) -> tauri::Result<()> {
    let probes = Arc::new(Probes::default());
    let listening = Arc::clone(&probes);
    window.listen("diag-page", move |event| {
        let payload = event.payload();
        diag!("page {payload}");
        match serde_json::from_str::<PageReport>(payload) {
            Ok(PageReport { kind, id: Some(id) }) if kind == "probe" => {
                listening.answered.fetch_max(id, Ordering::SeqCst);
            }
            Ok(PageReport { kind, id: Some(id) }) if kind == "frame" => {
                listening.framed.fetch_max(id, Ordering::SeqCst);
            }
            Ok(_) => {}
            Err(error) => diag!("page report not understood: {error}"),
        }
    });
    let main = window.clone();
    let installed = Mutex::new(Some(probes));
    window.with_webview(move |platform| {
        let Some(probes) = installed.lock().expect("never poisoned").take() else {
            return;
        };
        let webview = platform.inner();
        WebViewExt::settings(&webview)
            .expect("a WebKit webview has settings")
            .set_enable_write_console_messages_to_stdout(true);
        diag!(
            "webkit hardware acceleration policy={:?}",
            WebViewExt::settings(&webview).map(|settings| settings.hardware_acceleration_policy())
        );
        webview.connect_web_process_terminated(|_, reason| {
            diag!("web process terminated: {reason:?}");
        });
        webview.connect_is_web_process_responsive_notify(|webview| {
            diag!(
                "web process responsive={}",
                webview.is_web_process_responsive()
            );
        });
        webview.connect_load_failed(|_, event, uri, error| {
            diag!("load failed at {event:?} for {uri}: {error}");
            false
        });
        webview.connect_map(|widget| diag!("{}", widget_state("webview map", widget)));
        webview.connect_unmap(|widget| diag!("{}", widget_state("webview unmap", widget)));
        let last_size = std::cell::Cell::new((0, 0));
        webview.connect_size_allocate(move |_, allocation| {
            let size = (allocation.width(), allocation.height());
            if size != last_size.replace(size) {
                diag!("webview size={}x{}", size.0, size.1);
            }
        });
        webview.connect_scale_factor_notify(|widget| {
            diag!("webview scale={}", widget.scale_factor());
        });
        if let Some(toplevel) = webview.toplevel() {
            toplevel.connect_map(|widget| diag!("{}", widget_state("window map", widget)));
            toplevel.connect_unmap(|widget| diag!("{}", widget_state("window unmap", widget)));
            toplevel.connect_window_state_event(|_, event| {
                diag!("window state={:?}", event.new_window_state());
                glib::Propagation::Proceed
            });
        }

        let resumed = (main.clone(), webview.clone(), Arc::clone(&probes));
        let system = match gio::bus_get_sync(gio::BusType::System, gio::Cancellable::NONE) {
            Ok(system) => {
                system.signal_subscribe(
                    Some("org.freedesktop.login1"),
                    Some("org.freedesktop.login1.Manager"),
                    Some("PrepareForSleep"),
                    Some("/org/freedesktop/login1"),
                    None,
                    gio::DBusSignalFlags::NONE,
                    move |_, _, _, _, _, parameters| {
                        let Some((sleeping,)) = parameters.get::<(bool,)>() else {
                            diag!("PrepareForSleep with parameters {parameters}");
                            return;
                        };
                        if sleeping {
                            diag!("system suspending");
                            return;
                        }
                        diag!("system resumed");
                        let (window, webview, probes) = &resumed;
                        for (after, why) in [(0, "resume"), (2, "resume+2s"), (15, "resume+15s")] {
                            let (window, webview, probes) =
                                (window.clone(), webview.clone(), Arc::clone(probes));
                            glib::timeout_add_local_once(Duration::from_secs(after), move || {
                                probe(&window, &webview, &probes, why);
                            });
                        }
                    },
                );
                Some(system)
            }
            Err(error) => {
                diag!("suspend and resume are not logged: the system bus is unreachable: {error}");
                None
            }
        };
        glib::timeout_add_local(PROBE_EVERY, move || {
            let _subscribed = &system;
            probe(&main, &webview, &probes, "periodic");
            glib::ControlFlow::Continue
        });
    })
}

pub fn window_event(event: &tauri::WindowEvent) {
    diag!("window event {event:?}");
}
