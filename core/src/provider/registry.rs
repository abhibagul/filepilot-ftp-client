use super::{Protocol, TransferProvider};

/// Factory that creates the right provider based on protocol.
pub struct ProviderRegistry;

impl ProviderRegistry {
    /// Create a new (disconnected) provider for the given protocol.
    pub fn create(protocol: Protocol) -> Result<Box<dyn TransferProvider>, super::ProviderError> {
        Ok(match protocol {
            Protocol::Sftp => Box::new(super::sftp::SftpProvider::new()),
            Protocol::Local => Box::new(super::local::LocalProvider::new()),
            Protocol::Ftp | Protocol::Ftps => Box::new(super::ftp::FtpProvider::new(protocol)),
            Protocol::S3
            | Protocol::Oss
            | Protocol::Cos
            | Protocol::Obs
            | Protocol::Gcs
            | Protocol::AzureBlob
            | Protocol::WebDav
            | Protocol::GoogleDrive
            | Protocol::Dropbox
            | Protocol::OneDrive => Box::new(super::cloud::CloudProvider::new(protocol)),
            Protocol::Custom => Box::new(super::plugin::PluginProvider::new()),
        })
    }

    /// List all currently supported protocols.
    pub fn supported_protocols() -> Vec<Protocol> {
        vec![
            Protocol::Sftp,
            Protocol::Ftp,
            Protocol::Ftps,
            Protocol::Local,
            Protocol::S3,
            Protocol::Oss,
            Protocol::Cos,
            Protocol::Obs,
            Protocol::Gcs,
            Protocol::AzureBlob,
            Protocol::WebDav,
            Protocol::GoogleDrive,
            Protocol::Dropbox,
            Protocol::OneDrive,
            Protocol::Custom,
        ]
    }
}
