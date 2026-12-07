use std::fs::File;
use std::io::{Seek, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use crate::commands::ssh::SshCredentials;
use tauri::State;
use crate::AppState;

fn zip_dir<W>(
    it: &mut std::fs::ReadDir,
    prefix: &Path,
    zip: &mut zip::ZipWriter<W>,
    options: SimpleFileOptions,
) -> Result<(), String>
where
    W: Write + Seek,
{
    for entry in it.flatten() {
        let path = entry.path();
        // Symlinked folders could loop forever; skip links entirely.
        if entry.file_type().map(|t| t.is_symlink()).unwrap_or(true) {
            continue;
        }
        let name = path.strip_prefix(prefix)
            .map_err(|e| e.to_string())?
            .to_string_lossy()
            .to_string()
            .replace('\\', "/");

        if path.is_dir() {
            zip.add_directory(&name, options).map_err(|e| e.to_string())?;
            let mut rd = std::fs::read_dir(&path).map_err(|e| e.to_string())?;
            zip_dir(&mut rd, prefix, zip, options)?;
        } else if path.is_file() {
            zip.start_file(&name, options).map_err(|e| e.to_string())?;
            let mut f = File::open(&path).map_err(|e| e.to_string())?;
            std::io::copy(&mut f, zip).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// Write `sources` (files or folders) into a .tar or .tar.gz archive.
fn compress_tar(sources: &[String], dest_archive: &str, gzip: bool) -> Result<(), String> {
    fn append_all<W: Write>(builder: &mut tar::Builder<W>, sources: &[String]) -> Result<(), String> {
        builder.follow_symlinks(false);
        for src in sources {
            let path = Path::new(src);
            if !path.exists() {
                return Err(format!("Source path does not exist: {}", src));
            }
            let name = path.file_name().ok_or_else(|| "Invalid filename".to_string())?;
            if path.is_dir() {
                builder.append_dir_all(name, path).map_err(|e| e.to_string())?;
            } else {
                builder.append_path_with_name(path, name).map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }

    let file = File::create(dest_archive).map_err(|e| e.to_string())?;
    if gzip {
        let mut builder = tar::Builder::new(flate2::write::GzEncoder::new(file, flate2::Compression::default()));
        append_all(&mut builder, sources)?;
        let encoder = builder.into_inner().map_err(|e| e.to_string())?;
        encoder.finish().map_err(|e| e.to_string())?;
    } else {
        let mut builder = tar::Builder::new(file);
        append_all(&mut builder, sources)?;
        builder.into_inner().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn compress_local(sources: Vec<String>, dest_archive: String) -> Result<(), String> {
    // The archive format follows the name the user typed.
    let lower = dest_archive.to_lowercase();
    if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") || lower.ends_with(".tar") {
        let gzip = !lower.ends_with(".tar");
        return tokio::task::spawn_blocking(move || compress_tar(&sources, &dest_archive, gzip))
            .await
            .map_err(|e| e.to_string())?;
    }
    tokio::task::spawn_blocking(move || {
        let file = File::create(&dest_archive).map_err(|e| e.to_string())?;
        let mut zip = zip::ZipWriter::new(file);
        // large_file: allow entries over 4 GiB (ZIP64).
        let options = SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .large_file(true);

        for src in sources {
            let path = Path::new(&src);
            if !path.exists() {
                return Err(format!("Source path does not exist: {}", src));
            }

            let name = path.file_name()
                .ok_or_else(|| "Invalid filename".to_string())?
                .to_string_lossy()
                .to_string();

            if path.is_dir() {
                zip.add_directory(&name, options).map_err(|e| e.to_string())?;
                let mut rd = std::fs::read_dir(path).map_err(|e| e.to_string())?;
                zip_dir(&mut rd, path.parent().unwrap_or(path), &mut zip, options)?;
            } else if path.is_file() {
                zip.start_file(&name, options).map_err(|e| e.to_string())?;
                let mut f = File::open(path).map_err(|e| e.to_string())?;
                std::io::copy(&mut f, &mut zip).map_err(|e| e.to_string())?;
            }
        }
        zip.finish().map_err(|e| e.to_string())?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn decompress_local(archive_path: String, dest_dir: String) -> Result<(), String> {
    let lower = archive_path.to_lowercase();
    if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") || lower.ends_with(".tar") {
        let gzip = !lower.ends_with(".tar");
        return tokio::task::spawn_blocking(move || {
            let file = File::open(&archive_path).map_err(|e| e.to_string())?;
            std::fs::create_dir_all(&dest_dir).map_err(|e| e.to_string())?;
            // `unpack` refuses entries that would land outside `dest_dir`.
            if gzip {
                tar::Archive::new(flate2::read::GzDecoder::new(file)).unpack(&dest_dir)
            } else {
                tar::Archive::new(file).unpack(&dest_dir)
            }
            .map_err(|e| format!("Extracting {}: {}", archive_path, e))
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    tokio::task::spawn_blocking(move || {
        let file = File::open(&archive_path).map_err(|e| e.to_string())?;
        let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;

        for i in 0..archive.len() {
            let mut file = archive.by_index(i).map_err(|e| e.to_string())?;
            let outpath = match file.enclosed_name() {
                Some(path) => Path::new(&dest_dir).join(path),
                None => continue,
            };

            if file.name().ends_with('/') {
                std::fs::create_dir_all(&outpath).map_err(|e| e.to_string())?;
            } else {
                if let Some(p) = outpath.parent() {
                    if !p.exists() {
                        std::fs::create_dir_all(p).map_err(|e| e.to_string())?;
                    }
                }
                let mut outfile = File::create(&outpath).map_err(|e| e.to_string())?;
                std::io::copy(&mut file, &mut outfile).map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn compress_remote(
    state: State<'_, AppState>,
    credentials: SshCredentials,
    parent_dir: String,
    sources: Vec<String>,
    dest_archive_name: String,
) -> Result<String, String> {
    if sources.is_empty() {
        return Err("Nothing selected to compress".to_string());
    }
    use crate::shell::{quote, quote_path};
    // Single-quote every user value so names like `$(…)` or `a"b` can't run
    // shell code; names starting with `-` are passed as `./-name`.
    let sources_quoted = sources.iter().map(|s| quote_path(s)).collect::<Vec<_>>().join(" ");
    let archive = quote_path(&dest_archive_name);
    let lower = dest_archive_name.to_lowercase();
    let cmd = if lower.ends_with(".zip") {
        format!("cd {} && zip -r -q {} {}", quote(&parent_dir), archive, sources_quoted)
    } else if lower.ends_with(".tar") {
        format!("cd {} && tar -cf {} -- {}", quote(&parent_dir), archive, sources_quoted)
    } else {
        format!("cd {} && tar -czf {} -- {}", quote(&parent_dir), archive, sources_quoted)
    };

    crate::commands::ssh::execute_ssh_command(state, credentials, cmd).await
}

#[tauri::command]
pub async fn decompress_remote(
    state: State<'_, AppState>,
    credentials: SshCredentials,
    archive_path: String,
    dest_dir: String,
) -> Result<String, String> {
    use crate::shell::quote_path;
    let archive = quote_path(&archive_path);
    let dest = quote_path(&dest_dir);
    let lower = archive_path.to_lowercase();
    let cmd = if lower.ends_with(".zip") {
        format!("unzip -o -q {} -d {}", archive, dest)
    } else if lower.ends_with(".tar") {
        format!("mkdir -p {d} && tar -xf {} -C {d}", archive, d = dest)
    } else {
        // tar detects gzip/bzip2/xz compression on its own.
        format!("mkdir -p {d} && tar -xf {} -C {d}", archive, d = dest)
    };

    crate::commands::ssh::execute_ssh_command(state, credentials, cmd).await
}
