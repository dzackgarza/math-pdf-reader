mod process_config;

#[cfg(target_os = "linux")]
mod diagnostics;
#[cfg(target_os = "linux")]
mod stylus;

use std::fmt;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};

use pdf_bucket::config::{app_config, BucketConfig, QUIT_SAVE_WAIT};
use pdf_bucket::contract::AppConfig;
use pdf_bucket::Serving;
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use serde::Deserialize;
use tauri::ipc::CapabilityBuilder;
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::TrayIconBuilder;
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{
    AppHandle, Emitter, Listener, Manager, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;

fn report(app: &AppHandle, what: &str, error: impl fmt::Display) {
    let message = format!("{what}: {error}");
    eprintln!("pdf-bucket: {message}");
    app.dialog()
        .message(message)
        .title("Math PDF Reader")
        .kind(MessageDialogKind::Error)
        .show(|_| {});
}

fn show_main_window(app: &AppHandle) -> tauri::Result<()> {
    let window = app
        .get_webview_window("main")
        .ok_or(tauri::Error::WindowNotFound)?;
    window.show()?;
    window.unminimize()?;
    window.set_focus()
}

fn show_or_report(app: &AppHandle) {
    if let Err(error) = show_main_window(app) {
        report(app, "The window could not be shown", error);
    }
}

fn failure_page(page: &Url, report: &str) -> Url {
    let mut url = page.clone();
    url.set_fragment(Some(
        &utf8_percent_encode(report, NON_ALPHANUMERIC).to_string(),
    ));
    url
}

fn show_failure(app: &AppHandle, page: Option<&Url>, failure: &str) {
    eprintln!("pdf-bucket: {failure}");
    let navigated = match (app.get_webview_window("main"), page) {
        (Some(window), Some(page)) => window.navigate(failure_page(page, failure)),
        (None, _) => Err(tauri::Error::WindowNotFound),
        (Some(_), None) => {
            report(app, "Math PDF Reader does not serve", failure);
            return;
        }
    };
    if let Err(error) = navigated {
        report(app, failure, error);
        return;
    }
    show_or_report(app);
}

enum StartFailure {
    Envrc(process_config::EnvrcFailure),
    Root(PathBuf, std::io::Error),
    NoWebBundle(PathBuf),
    Port(u64),
    Bind(String, std::io::Error),
}

impl fmt::Display for StartFailure {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Envrc(failure) => write!(formatter, "{failure}"),
            Self::Root(root, error) => {
                write!(
                    formatter,
                    "Math PDF Reader could not make its library folder {}: {error}.",
                    root.display()
                )
            }
            Self::NoWebBundle(page) => write!(
                formatter,
                "Math PDF Reader is missing its library page {}; run `just provision` to install it.",
                page.display()
            ),
            Self::Port(port) => write!(
                formatter,
                "pdf-bucket.config.json names port {port}, which is not a TCP port."
            ),
            Self::Bind(origin, error) => {
                write!(
                    formatter,
                    "Math PDF Reader could not serve {origin}: {error}."
                )
            }
        }
    }
}

fn start(config: &AppConfig) -> Result<Serving, StartFailure> {
    let bucket =
        BucketConfig::configured(process_config::process_env().map_err(StartFailure::Envrc)?);
    std::fs::create_dir_all(&bucket.root)
        .map_err(|error| StartFailure::Root(bucket.root.clone(), error))?;
    let page = bucket.web_dir.join("index.html");
    if !page.is_file() {
        return Err(StartFailure::NoWebBundle(page));
    }
    let host = config.server.host.to_string();
    let port = u16::try_from(config.server.port.get())
        .map_err(|_too_large| StartFailure::Port(config.server.port.get()))?;
    tauri::async_runtime::block_on(pdf_bucket::serve(bucket, &host, port))
        .map_err(|error| StartFailure::Bind(format!("http://{host}:{port}"), error))
}

#[derive(Deserialize)]
#[serde(tag = "status", rename_all = "lowercase")]
enum QuitSettled {
    Settled,
    Failed { message: String },
}

fn ask_before_quitting(app: &AppHandle, reason: &str) {
    eprintln!("pdf-bucket: {reason}");
    show_or_report(app);
    let quitting = app.clone();
    app.dialog()
        .message(format!(
            "{reason}\n\nQuit anyway? Annotations that are not saved are lost."
        ))
        .title("Math PDF Reader")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Quit".to_string(),
            "Keep open".to_string(),
        ))
        .show(move |quit| {
            if quit {
                quitting.exit(0);
            }
        });
}

fn quit(app: &AppHandle) {
    let (settled, answer) = tokio::sync::oneshot::channel::<String>();
    let settled = Mutex::new(Some(settled));
    app.once("quit-settled", move |event| {
        if let Some(settled) = settled.lock().expect("never poisoned").take() {
            match settled.send(event.payload().to_string()) {
                Ok(()) => {}
                Err(_late) => {}
            }
        }
    });
    if let Err(error) = app.emit_to("main", "quit-requested", ()) {
        ask_before_quitting(
            app,
            &format!("The open readers could not be asked to save: {error}."),
        );
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        match tokio::time::timeout(QUIT_SAVE_WAIT, answer).await {
            Ok(Ok(payload)) => match serde_json::from_str::<QuitSettled>(&payload) {
                Ok(QuitSettled::Settled) => app.exit(0),
                Ok(QuitSettled::Failed { message }) => {
                    ask_before_quitting(&app, &format!("A reader could not save: {message}"));
                }
                Err(error) => ask_before_quitting(
                    &app,
                    &format!("The library answered the quit with {payload}: {error}."),
                ),
            },
            Ok(Err(_dropped)) => ask_before_quitting(&app, "The library did not answer the quit."),
            Err(_elapsed) => ask_before_quitting(
                &app,
                &format!(
                    "The open readers did not finish saving within {} seconds.",
                    QUIT_SAVE_WAIT.as_secs()
                ),
            ),
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() -> tauri::Result<()> {
    #[cfg(target_os = "linux")]
    diagnostics::record()?;
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_or_report(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .on_window_event(|window, event| {
            #[cfg(target_os = "linux")]
            diagnostics::window_event(event);
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                if let Err(error) = window.hide() {
                    report(window.app_handle(), "The window could not be hidden", error);
                }
            }
        })
        .setup(|app| {
            let config = app_config();
            let origin = format!("http://{}:{}", *config.server.host, config.server.port);
            app.add_capability(
                CapabilityBuilder::new("bucket-window-follow")
                    .remote(origin.clone())
                    .window("main")
                    .permission("core:window:allow-show")
                    .permission("core:window:allow-set-focus")
                    .permission("core:window:allow-unminimize")
                    .permission("core:event:allow-listen")
                    .permission("core:event:allow-unlisten")
                    .permission("core:event:allow-emit")
                    .permission("opener:default")
                    .permission("dialog:allow-open"),
            )?;
            let follower = format!(
                "{{ const followOpenEvents = {}\nfollowOpenEvents({}); }}",
                include_str!("follow-open-events.js"),
                serde_json::to_string(&origin)?
            );
            let page_diagnostics = format!(
                "{{ const pageDiagnostics = {}\npageDiagnostics({}); }}",
                include_str!("diagnostics.js"),
                serde_json::to_string(&origin)?
            );
            let pen_bridge = format!(
                "{{ const penBridge = {}\npenBridge({}); }}",
                include_str!("pen-bridge.js"),
                serde_json::to_string(&origin)?
            );

            let started = start(&config);
            let serving = started.is_ok();

            let pending = Mutex::new(Some(match &started {
                Ok(serving) => Ok(serving.origin.parse::<Url>()?),
                Err(failure) => {
                    eprintln!("pdf-bucket: {failure}");
                    Err(failure.to_string())
                }
            }));
            let page = Arc::new(OnceLock::<Url>::new());
            let loaded = Arc::clone(&page);
            let mut window_config = app
                .config()
                .app
                .windows
                .first()
                .ok_or(tauri::Error::WindowNotFound)?
                .clone();
            window_config.url = WebviewUrl::App("index.html".into());
            let opener = app.handle().clone();
            WebviewWindowBuilder::from_config(app.handle(), &window_config)?
                .initialization_script(follower)
                .initialization_script(pen_bridge)
                .initialization_script(page_diagnostics)
                .on_new_window(move |url, _features| {
                    if let Err(error) = opener.opener().open_url(url.as_str(), None::<&str>) {
                        report(&opener, &format!("{url} could not be opened"), error);
                    }
                    NewWindowResponse::Deny
                })
                .on_page_load(move |window, payload| {
                    if payload.event() != PageLoadEvent::Finished {
                        return;
                    }
                    let Some(destination) = pending.lock().expect("never poisoned").take() else {
                        return;
                    };
                    let own_page = payload.url().clone();
                    let target = match destination {
                        Ok(origin) => origin,
                        Err(failure) => failure_page(&own_page, &failure),
                    };
                    match loaded.set(own_page) {
                        Ok(()) => {}
                        Err(_set_before) => unreachable!("the app's own page loads first, once"),
                    }
                    if let Err(error) = window.navigate(target.clone()) {
                        report(
                            window.app_handle(),
                            &format!("The window could not open {target}"),
                            error,
                        );
                    }
                })
                .build()?;
            #[cfg(target_os = "linux")]
            if let Err(error) = app
                .get_webview_window("main")
                .ok_or(tauri::Error::WindowNotFound)
                .and_then(|window| diagnostics::attach(&window))
            {
                report(
                    app.handle(),
                    "Window diagnostics could not be installed",
                    error,
                );
            }
            #[cfg(target_os = "linux")]
            if let Err(error) = app
                .get_webview_window("main")
                .ok_or(tauri::Error::WindowNotFound)
                .and_then(|window| stylus::attach(&window))
            {
                report(
                    app.handle(),
                    "The stylus bridge could not be installed",
                    error,
                );
            }
            if let Ok(serving) = started {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let failure = match serving.task.await {
                        Ok(Ok(())) => "Math PDF Reader's server stopped.".to_string(),
                        Ok(Err(error)) => format!("Math PDF Reader's server stopped: {error}."),
                        Err(error) => format!("Math PDF Reader's server failed: {error}."),
                    };
                    show_failure(&handle, page.get(), &failure);
                });
            }

            let show = MenuItemBuilder::with_id("show", "Show Math PDF Reader").build(app)?;
            let quit_item = MenuItemBuilder::with_id("quit", "Quit Math PDF Reader").build(app)?;
            let menu = MenuBuilder::new(app)
                .item(&show)
                .separator()
                .item(&quit_item)
                .build()?;
            #[cfg(target_os = "linux")]
            gtk::glib::set_application_name("Math PDF Reader");
            TrayIconBuilder::with_id("main")
                .icon(
                    app.default_window_icon()
                        .expect("tauri.conf.json bundles the app icon")
                        .clone(),
                )
                .menu(&menu)
                .on_menu_event(move |app, event| match event.id().as_ref() {
                    "show" => show_or_report(app),
                    "quit" if serving => quit(app),
                    "quit" => app.exit(0),
                    other => report(app, "The tray menu has no item", other),
                })
                .build(app)?;
            Ok(())
        })
        .run(tauri::generate_context!())
}
