// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `FilePilot mcp`: run the MCP server for AI agents on stdin/stdout
    // instead of opening the window (agents start it this way).
    if std::env::args().nth(1).as_deref() == Some("mcp") {
        std::process::exit(filepilot_lib::run_mcp());
    }
    filepilot_lib::run()
}
