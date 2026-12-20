import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { frontFileTab } from '../../stores/fileSystemStore';
import { X, Loader2, AlertCircle, Server, Cloud, CheckCircle2, LogIn, KeyRound, Terminal, ShieldCheck, Globe, Lock, Star, ChevronRight } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { parseServerUrl, type ServerUrl } from '../../lib/serverUrl';
import { Select, type SelectOption } from '../ui/Select';
import { openUrl } from '@tauri-apps/plugin-opener';
import { useConnectionStore } from '../../stores/connectionStore';
import { useToastStore } from '../../stores/toastStore';
import { useSecurityStore } from '../../stores/securityStore';
import { MasterPasswordModal } from './MasterPasswordModal';
import type { ConnectionProfile, Protocol } from '../../types/connection';
import { openProfile } from '../../lib/openProfile';
import { OrganiseFields, FolderFields, applyExtras, extrasFromProfile, tagsWithExtras, type ProfileExtras } from './ProfileExtrasFields';
import * as api from '../../lib/tauri-api';
import {
  CLOUD_PROVIDERS,
  findCloudProvider,
  resolveEndpoint,
  type CloudProviderPreset,
} from '../../lib/cloudProviders';

interface ConnectionModalProps {
  onClose: () => void;
  /** Edit this saved connection instead of making a new one. */
  editProfile?: ConnectionProfile | null;
  /** A new connection filled in from a server link (sftp://…). */
  fromUrl?: ServerUrl | null;
}

type Mode = 'sftp' | 'ftp' | 'ftps' | 'webdav' | 'cloud';
type Section = 'type' | 'server' | 'login' | 'advanced' | 'save' | 'more';

/** The form section an error message is about. */
function sectionForError(msg: string): Section {
  if (/name/i.test(msg) && /connection/i.test(msg)) return 'save';
  if (/key|password|token|sign in|access|secret/i.test(msg)) return 'login';
  return 'server';
}

const MODES: { value: Mode; label: string; port: number }[] = [
  { value: 'sftp', label: 'SFTP', port: 22 },
  { value: 'ftp', label: 'FTP', port: 21 },
  // Explicit FTPS (AUTH TLS) on port 21 is the common setup; implicit uses 990.
  { value: 'ftps', label: 'FTPS', port: 21 },
  { value: 'webdav', label: 'WebDAV', port: 443 },
  { value: 'cloud', label: 'Cloud', port: 443 },
];

const inputClass =
  'w-full px-3 py-2 bg-surface-3 border border-border hover:border-border-hover rounded-lg text-xs text-text-primary ' +
  'placeholder:text-text-muted focus:outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500/20 transition-all duration-150';
const labelClass = 'block text-[11px] font-bold text-text-secondary uppercase tracking-wider mb-1.5';

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  const labelId = useId();
  const hintId = useId();
  const ref = useRef<HTMLDivElement>(null);
  // Name the field's control after the visible label (and describe it with
  // the hint) for screen readers, without every caller passing ids.
  useEffect(() => {
    const control = ref.current?.querySelector<HTMLElement>('input, select, textarea');
    if (!control) return;
    if (!control.hasAttribute('aria-label') && !control.hasAttribute('aria-labelledby')) {
      control.setAttribute('aria-labelledby', labelId);
    }
    if (hint) control.setAttribute('aria-describedby', hintId);
  });
  return (
    <div ref={ref} className="text-left">
      <label id={labelId} className={labelClass}>{label}</label>
      {children}
      {hint && <p id={hintId} className="mt-1 text-[11px] text-text-muted leading-snug">{hint}</p>}
    </div>
  );
}

/** One titled part of the connection form (the list on the left jumps to it). */
function FormSection({ id, title, hint, children }: { id: string; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section data-section={id} aria-labelledby={`cm-h-${id}`} className="space-y-4 pb-6 mb-6 border-b border-border last:border-b-0 last:mb-0">
      <div>
        <h3 id={`cm-h-${id}`} className="text-sm font-bold text-text-primary">
          {title}
        </h3>
        {hint && <p className="text-[11px] text-text-muted mt-0.5">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

/** Native cloud APIs (the rest are S3-compatible or personal drives). */
const NATIVE_IDS = ['aws', 'aliyun', 'tencent', 'huawei', 'gcs', 'azure'];

/** Choices for an FTP server's clock: find out, or UTC−12 … UTC+14 (half and quarter hours where they exist). */
const TIME_OFFSETS = [
  { value: '', label: 'Find out automatically' },
  ...[-720, -660, -600, -570, -540, -480, -420, -360, -300, -240, -210, -180, -120, -60, 0, 60, 120, 180, 210, 240, 270, 300, 330, 345, 360, 390, 420, 480, 525, 540, 570, 600, 630, 660, 720, 765, 780, 840].map((m) => ({
    value: String(m),
    label: `UTC${m < 0 ? '−' : '+'}${Math.floor(Math.abs(m) / 60)}${Math.abs(m) % 60 ? `:${String(Math.abs(m) % 60).padStart(2, '0')}` : ''}${m === 0 ? ' (same as UTC)' : ''}`,
  })),
];

export function ConnectionModal({ onClose, editProfile = null, fromUrl = null }: ConnectionModalProps) {
  const connect = useConnectionStore((s) => s.connect);
  const saveProfile = useConnectionStore((s) => s.saveProfile);
  const updateProfile = useConnectionStore((s) => s.updateProfile);
  const isEdit = !!editProfile;
  /** Secrets this profile already has in the keychain. */
  const savedSecrets = (editProfile?.options?.secret_options ?? '').split(',').filter(Boolean);
  const [saving, setSaving] = useState(false);
  const isConnecting = useConnectionStore((s) => s.isConnecting);
  const connectionError = useConnectionStore((s) => s.connectionError);
  const clearError = useConnectionStore((s) => s.clearError);

  const isMasterSet = useSecurityStore((s) => s.isMasterSet);

  const [mode, setMode] = useState<Mode>('sftp');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('22');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [profileName, setProfileName] = useState('');
  const [saveAsProfile, setSaveAsProfile] = useState(true);
  const [showSetupMaster, setShowSetupMaster] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [testSuccess, setTestSuccess] = useState<string | null>(null);

  // FTPS
  const [ftpsMode, setFtpsMode] = useState<'explicit' | 'implicit'>('explicit');
  const [ftpsAcceptInvalid, setFtpsAcceptInvalid] = useState(false);
  /** FTP server's clock, minutes ahead of UTC ('' = find out by itself). */
  const [ftpTimeOffset, setFtpTimeOffset] = useState('');

  // WebDAV
  const [webdavToken, setWebdavToken] = useState('');

  // Cloud storage
  const [providerId, setProviderId] = useState('aws');
  const preset = useMemo<CloudProviderPreset>(() => findCloudProvider(providerId) ?? CLOUD_PROVIDERS[0], [providerId]);
  const [region, setRegion] = useState(preset.defaultRegion ?? '');
  const [accountId, setAccountId] = useState('');
  const [endpoint, setEndpoint] = useState('');
  const [rootPrefix, setRootPrefix] = useState('');
  const [addressing, setAddressing] = useState<'auto' | 'path' | 'virtual'>('auto');
  const [sessionToken, setSessionToken] = useState('');
  const [storageClass, setStorageClass] = useState('');
  const [sse, setSse] = useState('');
  const [kmsKeyId, setKmsKeyId] = useState('');
  const [ossNetwork, setOssNetwork] = useState<'public' | 'internal' | 'accelerate' | 'accelerate-overseas'>('public');
  const [concurrency, setConcurrency] = useState('4');
  const [gcsKeyPath, setGcsKeyPath] = useState('');
  const [azureSas, setAzureSas] = useState('');

  // Personal drives (OAuth)
  const [driveAccount, setDriveAccount] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [useAccessToken, setUseAccessToken] = useState(false);
  const [oauthClientId, setOauthClientId] = useState('');
  const [oauthClientSecret, setOauthClientSecret] = useState('');
  const [msTenant, setMsTenant] = useState('');
  const [rememberClient, setRememberClient] = useState(true);
  const [oauthClients, setOauthClients] = useState<api.OAuthClientInfo[] | null>(null);

  // SFTP
  const [authMode, setAuthMode] = useState<'password' | 'keypair'>('password');
  const [privateKey, setPrivateKey] = useState('');
  const [privateKeyPassphrase, setPrivateKeyPassphrase] = useState('');
  const [privateKeyFilename, setPrivateKeyFilename] = useState('');
  const [keyInputType, setKeyInputType] = useState<'path' | 'file' | 'text'>('path');
  /** A key file used where it is (not copied into FilePilot). */
  const [privateKeyPath, setPrivateKeyPath] = useState('');

  const [jumpEnabled, setJumpEnabled] = useState(false);
  const [jumpHost, setJumpHost] = useState('');
  const [jumpPort, setJumpPort] = useState('22');
  const [jumpUsername, setJumpUsername] = useState('');
  const [jumpAuthMode, setJumpAuthMode] = useState<'password' | 'keypair'>('password');
  const [jumpPassword, setJumpPassword] = useState('');
  const [jumpPrivateKey, setJumpPrivateKey] = useState('');
  const [jumpPrivateKeyFilename, setJumpPrivateKeyFilename] = useState('');
  const [jumpKeyInputType, setJumpKeyInputType] = useState<'file' | 'text'>('file');

  // Group, favourite, colour, production guard, start folders, web address.
  const [extras, setExtras] = useState<ProfileExtras>(() => extrasFromProfile(null));
  const [section, setSection] = useState<Section>('type');
  const [moreOpen, setMoreOpen] = useState(false);
  const scrollRef = useRef<HTMLFormElement>(null);
  const profilesForGroups = useConnectionStore((s) => s.profiles);
  // A message about a field goes away once the field is changed.
  useEffect(() => {
    if (useConnectionStore.getState().connectionError) clearError();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host, port, username, password, privateKeyPath, privateKey, profileName, endpoint, accountId, region]);
  const groupNames = useMemo(
    () => Array.from(new Set(profilesForGroups.map((p) => p.folder?.trim()).filter((f): f is string => !!f))).sort(),
    [profilesForGroups]
  );

  // Editing: fill the form from the saved profile once. Secrets stay in the
  // keychain; an empty secret field keeps the saved one.
  useEffect(() => {
    const p = editProfile;
    if (!p) return;
    const o = p.options ?? {};
    const simple = ['sftp', 'ftp', 'ftps', 'webdav'] as const;
    if ((simple as readonly string[]).includes(p.protocol)) {
      setMode(p.protocol as Mode);
    } else {
      setMode('cloud');
      const presetId = o.provider_preset || CLOUD_PROVIDERS.find((c) => c.protocol === p.protocol)?.id || 'aws';
      setProviderId(presetId);
      if (o.region) setRegion(o.region);
      if (o.endpoint) setEndpoint(o.endpoint);
      if (o.root) setRootPrefix(o.root);
      if (o.addressing_style === 'path' || o.addressing_style === 'virtual') setAddressing(o.addressing_style);
      if (o.storage_class) setStorageClass(o.storage_class);
      if (o.sse) setSse(o.sse);
      if (o.sse_kms_key_id) setKmsKeyId(o.sse_kms_key_id);
      if (o.oss_network) setOssNetwork(o.oss_network as typeof ossNetwork);
      if (o.multipart_concurrency) setConcurrency(o.multipart_concurrency);
      if (o.credential_path) setGcsKeyPath(o.credential_path);
      if (o.oauth_token_type === 'access') setUseAccessToken(true);
      if (o.client_id) setOauthClientId(o.client_id);
      if (o.ms_tenant) setMsTenant(o.ms_tenant);
      if (p.username) setDriveAccount(p.username);
    }
    setHost(p.host ?? '');
    setPort(p.port ? String(p.port) : String(MODES.find((m) => m.value === p.protocol)?.port ?? ''));
    setUsername(p.username ?? '');
    if (o.ftps_mode === 'implicit' || o.ftps_mode === 'explicit') setFtpsMode(o.ftps_mode);
    if (o.ftps_accept_invalid_certs === 'true') setFtpsAcceptInvalid(true);
    if (o.ftp_time_offset) setFtpTimeOffset(o.ftp_time_offset);
    const secrets = (o.secret_options ?? '').split(',');
    if (secrets.includes('private_key') || o.private_key) {
      setAuthMode('keypair');
      setKeyInputType('file');
    }
    if (o.private_key_path) {
      setAuthMode('keypair');
      setKeyInputType('path');
      setPrivateKeyPath(o.private_key_path);
    }
    if (o.jump_host) {
      setJumpEnabled(true);
      setJumpHost(o.jump_host);
      setJumpPort(o.jump_port || '22');
      setJumpUsername(o.jump_username || '');
      if (o.jump_auth_mode === 'keypair' || o.jump_auth_mode === 'password') setJumpAuthMode(o.jump_auth_mode);
    }
    setProfileName(p.name);
    const ex = extrasFromProfile(p);
    setExtras(ex);
    // Open "More settings" when the connection already uses some of them.
    setMoreOpen(!!(ex.folder || ex.favorite || ex.color || ex.production || ex.notes || ex.startRemote || ex.startLocal || ex.openLast || ex.webUrl));
    setSaveAsProfile(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editProfile?.id]);

  const isCloud = mode === 'cloud';
  const protocol: Protocol = isCloud ? preset.protocol : mode;
  const isDrive = isCloud && !!preset.oauth;
  const driveService = preset.protocol as api.DriveService;
  const driveClient = oauthClients?.find((c) => c.service === driveService);
  /** No built-in or saved OAuth app: the user has to supply a client ID. */
  const needsClientId = isDrive && oauthClients !== null && !driveClient?.builtin && !driveClient?.client_id;

  useEffect(() => {
    if (!isDrive || oauthClients !== null) return;
    api.getOAuthClients().then(setOauthClients).catch(() => setOauthClients([]));
  }, [isDrive, oauthClients]);


  const readFileInto = (setText: (t: string) => void, setName: (n: string) => void) =>
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      setName(file.name);
      const reader = new FileReader();
      reader.onload = (evt) => setText((evt.target?.result as string) ?? '');
      reader.readAsText(file);
    };

  const handleModeChange = (m: Mode) => {
    setMode(m);
    const def = MODES.find((x) => x.value === m);
    if (def) setPort(def.port.toString());
    if (m === 'ftps') setFtpsMode('explicit');
    clearError();
  };

  /** Fill the form from a server link (pasted, or opened from elsewhere). */
  const applyUrl = (u: ServerUrl) => {
    setMode(u.mode);
    if (u.ftpsMode) setFtpsMode(u.ftpsMode);
    setHost(u.host);
    setPort(String(u.port));
    if (u.username) setUsername(u.username);
    if (u.password) setPassword(u.password);
    if (u.path) setExtras((x) => ({ ...x, startRemote: u.path! }));
    if (!profileName) setProfileName(u.username ? `${u.username}@${u.host}` : u.host);
    clearError();
  };
  const appliedUrl = useRef(false);
  useEffect(() => {
    if (fromUrl && !appliedUrl.current) {
      appliedUrl.current = true;
      applyUrl(fromUrl);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromUrl]);

  const handleProviderChange = (id: string) => {
    setProviderId(id);
    const p = findCloudProvider(id);
    setRegion(p?.defaultRegion ?? '');
    setEndpoint('');
    setAccountId('');
    setStorageClass('');
    setSse('');
    setAddressing('auto');
    if (p?.oauth || preset.oauth) {
      setPassword('');
      setDriveAccount(null);
      setUseAccessToken(false);
      setOauthClientId('');
      setOauthClientSecret('');
      setMsTenant('');
    }
    clearError();
  };

  const handleSignIn = async () => {
    clearError();
    setSigningIn(true);
    try {
      const clientId = oauthClientId.trim();
      const res = await api.oauthSignIn(driveService, {
        clientId: clientId || undefined,
        clientSecret: clientId ? oauthClientSecret.trim() || undefined : undefined,
        tenant: msTenant.trim() || undefined,
      });
      setPassword(res.refresh_token);
      setDriveAccount(res.account ?? null);
      if (res.account) {
        setUsername(res.account);
        if (!profileName.trim()) setProfileName(`${preset.label} (${res.account})`);
      }
      if (clientId && rememberClient) {
        await api.saveOAuthClient(driveService, clientId, oauthClientSecret.trim(), msTenant.trim() || undefined);
        setOauthClients(null);
      }
    } catch (err: unknown) {
      useConnectionStore.setState({ connectionError: String(err) });
    } finally {
      setSigningIn(false);
    }
  };

  /** Endpoint actually used for the selected cloud preset. */
  const effectiveEndpoint = (): string | undefined => {
    if (!isCloud) return undefined;
    if (endpoint.trim()) return endpoint.trim();
    if (preset.endpoint) {
      if (preset.endpoint.includes('{region}') && !region.trim()) return undefined;
      if (preset.endpoint.includes('{account}') && !accountId.trim()) return undefined;
      return resolveEndpoint(preset.endpoint, region, accountId);
    }
    return undefined;
  };

  const buildOptions = () => {
    const options: Record<string, string> = {};
    if (isCloud) {
      options.provider_preset = preset.id;
      options.provider_label = preset.label;
      Object.assign(options, preset.options ?? {});
      const ep = effectiveEndpoint();
      if (ep) options.endpoint = ep;
      // Presets that fix a signing region (R2 "auto", Spaces) keep it.
      if (!preset.options?.region && !preset.noRegion && region.trim()) options.region = region.trim();
      if (rootPrefix.trim()) options.root = rootPrefix.trim().replace(/^\/+|\/+$/g, '');
      const style = addressing === 'auto' ? preset.addressing : addressing;
      if (preset.protocol === 's3' && style) options.addressing_style = style;
      if (sessionToken.trim()) options.session_token = sessionToken.trim();
      if (storageClass) options.storage_class = storageClass;
      if (sse) {
        options.sse = sse;
        if (kmsKeyId.trim()) options.sse_kms_key_id = kmsKeyId.trim();
      }
      if (preset.protocol === 'oss') options.oss_network = ossNetwork;
      if (concurrency && concurrency !== '4') options.multipart_concurrency = concurrency;
      if (preset.protocol === 'gcs' && gcsKeyPath.trim()) options.credential_path = gcsKeyPath.trim();
      if (preset.protocol === 'azureblob' && azureSas.trim()) options.sas_token = azureSas.trim();
      if (isDrive) {
        delete options.multipart_concurrency;
        if (useAccessToken) options.oauth_token_type = 'access';
        // A refresh token only works with the OAuth app that issued it, so
        // a connection signed in with its own app keeps that app.
        if (oauthClientId.trim()) {
          options.client_id = oauthClientId.trim();
          if (oauthClientSecret.trim()) options.client_secret = oauthClientSecret.trim();
        }
        if (preset.protocol === 'onedrive' && msTenant.trim()) options.ms_tenant = msTenant.trim();
      }
    }
    if ((mode === 'ftp' || mode === 'ftps') && ftpTimeOffset !== '') options.ftp_time_offset = ftpTimeOffset;
    if (mode === 'ftps') {
      options.ftps_mode = ftpsMode;
      if (ftpsAcceptInvalid) options.ftps_accept_invalid_certs = 'true';
    }
    if (mode === 'webdav' && webdavToken.trim()) {
      options.bearer_token = webdavToken.trim();
    }
    if (mode === 'sftp') {
      if (authMode === 'keypair') {
        if (keyInputType === 'path') {
          if (privateKeyPath.trim()) options.private_key_path = privateKeyPath.trim();
        } else if (privateKey) {
          options.private_key = privateKey;
        }
        if (privateKeyPassphrase) options.private_key_passphrase = privateKeyPassphrase;
      }
      if (jumpEnabled && jumpHost) {
        options.jump_host = jumpHost;
        options.jump_port = jumpPort || '22';
        options.jump_username = jumpUsername || 'root';
        options.jump_auth_mode = jumpAuthMode;
        if (jumpAuthMode === 'keypair') {
          options.jump_private_key = jumpPrivateKey;
        } else {
          options.jump_password = jumpPassword;
        }
      }
    }
    return applyExtras(options, extras);
  };

  /** Secret options the current form settings use. */
  const secretsInUse = (): string[] => {
    const used: string[] = [];
    if (mode === 'sftp' && authMode === 'keypair') {
      if (keyInputType !== 'path') used.push('private_key');
      used.push('private_key_passphrase');
    }
    if (mode === 'sftp' && jumpEnabled && jumpHost) used.push(jumpAuthMode === 'keypair' ? 'jump_private_key' : 'jump_password');
    if (isCloud) used.push('session_token');
    if (isCloud && preset.protocol === 'azureblob') used.push('sas_token');
    if (isDrive && oauthClientId.trim()) used.push('client_secret');
    if (mode === 'webdav') used.push('bearer_token');
    return used;
  };

  /** Options to save for an edited profile: saved secrets the form no
   *  longer uses are removed (empty value); blank ones are kept. */
  const optionsForUpdate = () => {
    const options = buildOptions();
    const used = secretsInUse();
    for (const key of savedSecrets) {
      if (!used.includes(key) && !(key in options)) options[key] = '';
    }
    return options;
  };

  /** Options for testing or connecting an edited profile: the saved secrets
   *  still in use are read from the keychain. */
  const optionsForEditedConnect = () => {
    const options = buildOptions();
    const used = secretsInUse();
    const keep = savedSecrets.filter((k) => used.includes(k) && !(k in options));
    if (keep.length) options.secret_options = keep.join(',');
    return options;
  };

  const validate = (): string | null => {
    if (isDrive) {
      if (!password.trim() && !editProfile?.credential_id) {
        return useAccessToken ? 'Paste an access token.' : `Sign in to ${preset.label} first.`;
      }
      return null;
    }
    if (!host.trim()) return isCloud ? `${preset.labels.bucket} is required.` : 'Host is required.';
    if (isCloud) {
      if (preset.needsEndpoint && !endpoint.trim()) return 'Enter the service endpoint URL.';
      if (preset.needsAccountId && !accountId.trim() && !endpoint.trim()) {
        return preset.id === 'oracle' ? 'Enter your Object Storage namespace.' : 'Enter your account ID.';
      }
      if ((preset.protocol === 'oss' || preset.protocol === 'cos' || preset.protocol === 'obs') && !region.trim() && !endpoint.trim()) {
        return 'Choose a region.';
      }
      if (preset.protocol === 'azureblob' && !username.trim()) return 'Enter the storage account name.';
    }
    if (mode === 'sftp' && authMode === 'keypair') {
      const savedKey = savedSecrets.includes('private_key') && keyInputType !== 'path';
      if (keyInputType === 'path' && !privateKeyPath.trim()) return 'Choose your private key file.';
      if (keyInputType !== 'path' && !privateKey && !savedKey) return 'Add your private key.';
    }
    if (!isCloud && mode !== 'webdav') {
      const n = parseInt(port, 10);
      if (!Number.isInteger(n) || n < 1 || n > 65535) return 'Port must be between 1 and 65535.';
    }
    return null;
  };

  const buildRequest = () => {
    // Editing: an empty password field means "use the saved one" (the
    // backend reads a credential id from the keychain).
    const typed = password || (isEdit ? editProfile?.credential_id : undefined) || undefined;
    const reqPassword = mode === 'sftp' && authMode === 'keypair' ? undefined : typed;
    return {
      protocol,
      // Drives have no host; show the account instead.
      host: isDrive ? driveAccount || preset.label : host.trim(),
      port: isCloud || mode === 'webdav' ? undefined : parseInt(port, 10) || undefined,
      username: username.trim() || undefined,
      password: reqPassword,
      options: isEdit ? optionsForEditedConnect() : buildOptions(),
      profile_id: isEdit ? editProfile?.id : undefined,
    };
  };

  /** Save the edited profile (and optionally connect to it). */
  const handleSaveEdit = async (andConnect: boolean) => {
    if (!editProfile) return;
    clearError();
    const invalid = validate();
    if (invalid) {
      useConnectionStore.setState({ connectionError: invalid });
      scrollTo(sectionForError(invalid));
      return;
    }
    if (!profileName.trim()) {
      useConnectionStore.setState({ connectionError: 'Give the connection a name.' });
      return;
    }
    const request = buildRequest();
    const updated: ConnectionProfile = {
      ...editProfile,
      name: profileName.trim(),
      protocol: request.protocol,
      host: request.host,
      port: request.port,
      username: request.username,
      options: optionsForUpdate(),
      folder: extras.folder.trim() || undefined,
      tags: tagsWithExtras(editProfile.tags, extras),
    };
    setSaving(true);
    try {
      // Only a newly typed password replaces the saved one.
      const newPassword = mode === 'sftp' && authMode === 'keypair' ? undefined : password || undefined;
      await updateProfile(updated, newPassword);
      useToastStore.getState().addToast(`Saved “${updated.name}”.`, 'success', 2500);
      onClose();
      if (andConnect) {
        const fresh = useConnectionStore.getState().profiles.find((p) => p.id === updated.id) ?? updated;
        await openProfile(fresh).catch((e) =>
          useToastStore.getState().addToast(`Could not connect to ${updated.name}: ${e}`, 'error', 10000)
        );
      }
    } catch (err) {
      useConnectionStore.setState({ connectionError: `Could not save: ${err}` });
    } finally {
      setSaving(false);
    }
  };

  const handleTestConnection = async () => {
    clearError();
    setTestSuccess(null);
    const invalid = validate();
    if (invalid) {
      useConnectionStore.setState({ connectionError: invalid });
      scrollTo(sectionForError(invalid));
      return;
    }
    setIsTesting(true);
    try {
      await api.testConnection(buildRequest());
      setTestSuccess('Connection test successful! Valid host and credentials.');
      setTimeout(() => setTestSuccess(null), 4000);
    } catch (err: unknown) {
      useConnectionStore.setState({ connectionError: String(err) });
    } finally {
      setIsTesting(false);
    }
  };

  const handleConnect = async () => {
    clearError();
    const invalid = validate();
    if (invalid) {
      useConnectionStore.setState({ connectionError: invalid });
      scrollTo(sectionForError(invalid));
      return;
    }
    const request = buildRequest();
    // Never into a plugin page or other tool tab: a files tab comes forward.
    frontFileTab();
    try {
      await connect(request);
    } catch {
      return; // the error is shown from the store
    }

    if (saveAsProfile) {
      const id = crypto.randomUUID();
      // An empty name means "call it after its address".
      const savedName =
        profileName.trim() || (isDrive ? `${preset.label}${driveAccount ? ` (${driveAccount})` : ''}` : host.trim().replace(/^https?:\/\//, '').split('/')[0]);
      try {
        // The password goes to the OS keychain (separate argument); never
        // into the profile record itself.
        await saveProfile(
          {
            id,
            name: savedName,
            protocol: request.protocol,
            host: request.host,
            port: request.port,
            username: request.username,
            options: request.options,
            folder: extras.folder.trim() || undefined,
            tags: tagsWithExtras([], extras),
          },
          request.password
        );
        // Link the new session to its profile (bookmarks, sidebar, vault rules).
        useConnectionStore.setState((st) => {
          const connId = st.activeConnection?.connection_id;
          if (!connId || !st.sessions[connId]) return {};
          return {
            activeProfileId: id,
            sessions: { ...st.sessions, [connId]: { ...st.sessions[connId], profileId: id } },
          };
        });
      } catch (err) {
        useToastStore.getState().addToast(`Connected, but the profile could not be saved: ${err}`, 'error', 10000);
      }
    }

    onClose();
  };

  const hostLabel = isCloud
    ? preset.labels.bucket
    : mode === 'webdav'
      ? 'WebDAV URL'
      : 'Host';
  const hostPlaceholder = isCloud
    ? preset.protocol === 'cos'
      ? 'examplebucket-1250000000'
      : 'my-bucket'
    : mode === 'webdav'
      ? 'https://cloud.example.com/remote.php/dav/files/me'
      : 'example.com';

  const usernameLabel = isCloud ? preset.labels.accessKey : 'Username';
  const passwordLabel = isCloud ? preset.labels.secretKey : 'Password';

  // ── One form in sections; the list on the left jumps to them ──────────

  const SECTIONS: { id: Section; label: string; show: boolean }[] = [
    { id: 'type', label: 'Connection type', show: true },
    { id: 'server', label: isDrive ? 'Account' : 'Server', show: !isDrive },
    { id: 'login', label: 'Login', show: true },
    { id: 'advanced', label: 'Advanced', show: mode === 'sftp' || mode === 'ftps' || isCloud },
    { id: 'save', label: 'Save', show: true },
    { id: 'more', label: 'More settings', show: isEdit || saveAsProfile },
  ];
  const shownSections = SECTIONS.filter((s) => s.show);

  const scrollTo = (id: Section) => {
    if (id === 'more') setMoreOpen(true);
    const root = scrollRef.current;
    const el = root?.querySelector<HTMLElement>(`[data-section="${id}"]`);
    if (root && el) {
      // After "More settings" has opened, so the scroll can reach it.
      setTimeout(() => root.scrollTo({ top: el.offsetTop - 12, behavior: 'smooth' }), id === 'more' ? 30 : 0);
    }
    setSection(id);
  };

  // Highlight the section being read.
  const onFormScroll = () => {
    const root = scrollRef.current;
    if (!root) return;
    const atBottom = root.scrollTop + root.clientHeight >= root.scrollHeight - 4;
    let current: Section = shownSections[0].id;
    for (const s of shownSections) {
      const el = root.querySelector<HTMLElement>(`[data-section="${s.id}"]`);
      if (el && el.offsetTop - 40 <= root.scrollTop) current = s.id;
    }
    if (atBottom) current = shownSections[shownSections.length - 1].id;
    if (current !== section) setSection(current);
  };

  const MODE_INFO: Record<Mode, { icon: React.ReactNode; desc: string }> = {
    sftp: { icon: <Terminal size={16} />, desc: 'SSH, encrypted' },
    ftp: { icon: <Server size={16} />, desc: 'Not encrypted' },
    ftps: { icon: <ShieldCheck size={16} />, desc: 'FTP + TLS' },
    webdav: { icon: <Globe size={16} />, desc: 'Web folders' },
    cloud: { icon: <Cloud size={16} />, desc: 'S3, Drive…' },
  };

  const providerOptions: SelectOption[] = [
    ...CLOUD_PROVIDERS.filter((p) => p.oauth).map((p) => ({ value: p.id, label: p.label, group: 'Personal drives' })),
    ...CLOUD_PROVIDERS.filter((p) => NATIVE_IDS.includes(p.id)).map((p) => ({ value: p.id, label: p.label, group: 'Object storage' })),
    ...CLOUD_PROVIDERS.filter((p) => !NATIVE_IDS.includes(p.id) && !p.oauth).map((p) => ({ value: p.id, label: p.label, group: 'S3-compatible' })),
  ];

  const keyChoices: { id: 'path' | 'file' | 'text'; label: string }[] = [
    { id: 'path', label: 'Key file on this computer' },
    { id: 'file', label: 'Copy a key file into FilePilot' },
    { id: 'text', label: 'Paste the key' },
  ];

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="conn-modal-title" className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />

      <div className="relative w-full max-w-3xl h-[min(700px,90vh)] bg-surface-1 text-text-primary border border-border rounded-xl shadow-2xl overflow-hidden animate-fade-in flex flex-col text-xs">
        <div className="flex items-center gap-3 px-5 py-3.5 border-b border-border bg-surface-2 shrink-0">
          <div className="p-1.5 rounded-lg bg-brand-500/10 text-brand-500">{isCloud ? <Cloud size={15} /> : <Server size={15} />}</div>
          <h2 id="conn-modal-title" className="flex-1 text-sm font-bold text-text-primary truncate">
            {isEdit ? `Edit “${editProfile?.name}”` : 'New connection'}
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1 rounded-lg hover:bg-surface-hover text-text-secondary hover:text-text-primary border-none bg-transparent cursor-pointer">
            <X size={16} />
          </button>
        </div>

        <div className="flex flex-1 min-h-0">
          {/* Section headings: jump to a section */}
          <nav aria-label="Sections" className="w-44 shrink-0 border-r border-border bg-surface-2/50 py-3 px-2">
            <ol className="space-y-0.5">
              {shownSections.map((s, i) => (
                <li key={s.id}>
                  <button
                    type="button"
                    onClick={() => scrollTo(s.id)}
                    aria-current={section === s.id ? 'true' : undefined}
                    className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-left text-xs border-none cursor-pointer transition-colors ${
                      section === s.id ? 'bg-brand-500/12 text-brand-500 font-semibold' : 'bg-transparent text-text-secondary hover:bg-surface-hover hover:text-text-primary'
                    }`}
                  >
                    <span
                      className={`w-5 h-5 shrink-0 rounded-full flex items-center justify-center text-[10px] font-bold ${
                        section === s.id ? 'bg-brand-500 text-white' : 'bg-surface-3 border border-border text-text-muted'
                      }`}
                    >
                      {i + 1}
                    </span>
                    {s.label}
                  </button>
                </li>
              ))}
            </ol>
          </nav>

          {/* The form */}
          <form
            ref={scrollRef}
            onScroll={onFormScroll}
            className="flex-1 min-w-0 overflow-y-auto px-6 py-5"
            onSubmit={(e) => {
              e.preventDefault();
              isEdit ? handleSaveEdit(true) : handleConnect();
            }}
          >
            <FormSection id="type" title="Connection type" hint="What kind of server or storage is it?">
              <div className="grid grid-cols-5 gap-2" role="radiogroup" aria-label="Connection type">
                {MODES.map((m) => (
                  <button
                    key={m.value}
                    type="button"
                    role="radio"
                    aria-checked={mode === m.value}
                    onClick={() => handleModeChange(m.value)}
                    className={`flex flex-col items-center gap-1 py-2.5 px-1 rounded-lg border cursor-pointer transition-colors ${
                      mode === m.value ? 'border-brand-500 bg-brand-500/10 text-brand-500' : 'border-border bg-surface-1 text-text-secondary hover:border-border-hover hover:text-text-primary'
                    }`}
                  >
                    {MODE_INFO[m.value].icon}
                    <span className="text-xs font-bold">{m.label}</span>
                    <span className="text-[10px] text-text-muted">{MODE_INFO[m.value].desc}</span>
                  </button>
                ))}
              </div>
              {isCloud && (
                <Field label="Service" hint={preset.description}>
                  <Select value={providerId} onChange={(v) => handleProviderChange(v)} options={providerOptions} aria-label="Cloud service" />
                </Field>
              )}
              {mode === 'ftp' && (
                <p className="flex items-start gap-1.5 text-[11px] text-accent-amber">
                  <AlertCircle size={12} className="shrink-0 mt-0.5" />
                  Plain FTP sends your password and files unencrypted. Choose SFTP or FTPS if the server offers it.
                </p>
              )}
            </FormSection>

            {!isDrive && (
              <FormSection id="server" title="Server" hint={isCloud ? `Where your ${preset.label} data is.` : 'The address of the server.'}>
                <div className="flex gap-3">
                  <div className="flex-1">
                    <Field label={hostLabel}>
                      <input
                        type="text"
                        value={host}
                        onChange={(e) => {
                          // A whole link (sftp://user@host:port/folder) fills in the form.
                          const u = !isCloud ? parseServerUrl(e.target.value) : null;
                          if (u) applyUrl(u);
                          else setHost(e.target.value);
                        }}
                        placeholder={hostPlaceholder}
                        title={isCloud ? undefined : 'A host name, or paste a link such as sftp://user@host:22/var/www'}
                        autoFocus
                        spellCheck={false}
                        className={inputClass}
                      />
                    </Field>
                  </div>
                  {!isCloud && mode !== 'webdav' && (
                    <div className="w-24">
                      <Field label="Port">
                        <input type="text" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/[^0-9]/g, ''))} className={inputClass} />
                      </Field>
                    </div>
                  )}
                </div>
                {mode === 'ftps' && (
                  <Field label="Encryption">
                    <Select
                      value={ftpsMode}
                      onChange={(v) => {
                        setFtpsMode(v);
                        setPort(v === 'implicit' ? '990' : '21');
                      }}
                      options={[
                        { value: 'explicit', label: 'Explicit TLS', description: 'Most servers. Port 21, encryption switched on after connecting.' },
                        { value: 'implicit', label: 'Implicit TLS', description: 'Older servers. Port 990, encrypted from the start.' },
                      ]}
                      aria-label="Encryption"
                    />
                  </Field>
                )}
                {isCloud && (
                  <div className="grid grid-cols-2 gap-3">
                    {!preset.noRegion && (
                      <Field label="Region" hint={preset.id === 'aws' && !region ? 'Auto-detect when empty' : undefined}>
                        {preset.regions && !preset.freeRegion ? (
                          <Select
                            value={region}
                            onChange={setRegion}
                            options={[
                              ...(preset.id === 'aws' ? [{ value: '', label: 'Auto-detect' }] : []),
                              ...preset.regions.map((r) => ({ value: r.id, label: r.label, description: r.id })),
                            ]}
                            searchable
                            aria-label="Region"
                          />
                        ) : (
                          <input type="text" value={region} onChange={(e) => setRegion(e.target.value)} placeholder={preset.defaultRegion || 'us-east-1'} className={inputClass} />
                        )}
                      </Field>
                    )}
                    {preset.needsAccountId && (
                      <Field label={preset.id === 'oracle' ? 'Namespace' : 'Account ID'}>
                        <input type="text" value={accountId} onChange={(e) => setAccountId(e.target.value)} placeholder={preset.id === 'oracle' ? 'axaxnpcrorw5' : '32-char account id'} spellCheck={false} className={inputClass} />
                      </Field>
                    )}
                    {preset.protocol === 'oss' && (
                      <Field label="Network">
                        <Select
                          value={ossNetwork}
                          onChange={setOssNetwork}
                          options={[
                            { value: 'public', label: 'Public internet' },
                            { value: 'internal', label: 'Internal', description: 'From ECS / VPC, free traffic' },
                            { value: 'accelerate', label: 'Transfer Acceleration', description: 'Global' },
                            { value: 'accelerate-overseas', label: 'Acceleration', description: 'Outside mainland China' },
                          ]}
                          aria-label="Network"
                        />
                      </Field>
                    )}
                    {preset.needsEndpoint && (
                      <div className="col-span-2">
                        <Field label="Endpoint URL">
                          <input type="text" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder={preset.id === 'minio' ? 'https://minio.example.com:9000' : 'https://…'} spellCheck={false} className={inputClass} />
                        </Field>
                      </div>
                    )}
                  </div>
                )}
              </FormSection>
            )}

            <FormSection id="login" title="Login" hint={isDrive ? `Sign in to ${preset.label}.` : undefined}>
              {isDrive && !useAccessToken && (
                <div className="rounded-lg border border-border bg-surface-2/50 p-3 space-y-2 text-left">
                  {password ? (
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <CheckCircle2 size={14} className="text-brand-500 shrink-0" />
                        <span className="text-[11px] text-text-primary truncate">Signed in{driveAccount ? ` as ${driveAccount}` : ''}</span>
                      </div>
                      <button type="button" onClick={handleSignIn} disabled={signingIn} className="shrink-0 px-2.5 py-1 rounded-md text-[11px] font-semibold border border-border bg-surface-3 hover:bg-surface-hover text-text-secondary cursor-pointer disabled:opacity-50">
                        {signingIn ? 'Waiting…' : 'Switch account'}
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={handleSignIn}
                          disabled={signingIn || (needsClientId && !oauthClientId.trim())}
                          className="flex-1 flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg text-xs font-semibold border-none cursor-pointer bg-brand-500 hover:bg-brand-600 text-white disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {signingIn ? (
                            <>
                              <Loader2 size={13} className="animate-spin" /> Waiting for the browser…
                            </>
                          ) : (
                            <>
                              <LogIn size={13} /> Sign in with {preset.label}
                            </>
                          )}
                        </button>
                        {signingIn && (
                          <button type="button" onClick={() => api.oauthCancelSignIn()} className="px-3 py-2 rounded-lg text-xs font-semibold border border-border bg-surface-3 hover:bg-surface-hover text-text-secondary cursor-pointer">
                            Cancel
                          </button>
                        )}
                      </div>
                      <p className="text-[11px] text-text-muted leading-snug">
                        {needsClientId
                          ? `This build has no ${preset.label} app registered: enter your own OAuth client ID under Advanced, or use an access token.`
                          : 'Your browser opens to sign in. FilePilot never sees your password; it keeps a revocable token in the system keychain.'}
                      </p>
                    </>
                  )}
                </div>
              )}

              {!(isCloud && preset.protocol === 'gcs') && !isDrive && (
                <Field label={usernameLabel}>
                  <input
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder={isCloud ? (preset.protocol === 'azureblob' ? 'mystorageaccount' : 'AKIA… / LTAI…') : 'root'}
                    spellCheck={false}
                    autoComplete="off"
                    className={inputClass}
                  />
                </Field>
              )}

              {mode === 'sftp' && (
                <Field label="Sign in with">
                  <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label="Sign in with">
                    {(['password', 'keypair'] as const).map((am) => (
                      <button
                        key={am}
                        type="button"
                        role="radio"
                        aria-checked={authMode === am}
                        onClick={() => setAuthMode(am)}
                        className={`flex items-center justify-center gap-1.5 py-2 rounded-lg border text-xs font-semibold cursor-pointer ${
                          authMode === am ? 'border-brand-500 bg-brand-500/10 text-brand-500' : 'border-border bg-surface-1 text-text-secondary hover:text-text-primary'
                        }`}
                      >
                        {am === 'password' ? <Lock size={13} /> : <KeyRound size={13} />}
                        {am === 'password' ? 'Password' : 'SSH key'}
                      </button>
                    ))}
                  </div>
                </Field>
              )}

              {(mode !== 'sftp' || authMode === 'password') && !(isCloud && preset.protocol === 'gcs') && !(isDrive && !useAccessToken) && (
                <Field
                  label={passwordLabel}
                  hint={
                    isEdit && editProfile?.credential_id
                      ? 'Leave empty to keep the saved one.'
                      : isDrive
                        ? 'Access tokens expire (usually after an hour); signing in is recommended.'
                        : isCloud && preset.protocol === 'azureblob'
                          ? 'Or leave empty and use a SAS token under Advanced.'
                          : isCloud && preset.id === 'aws'
                            ? 'Leave both keys empty for public (anonymous) buckets.'
                            : !isCloud
                              ? 'Leave empty to be asked each time you connect.'
                              : undefined
                  }
                >
                  <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={isEdit && editProfile?.credential_id ? '•••••••• (saved)' : ''} autoComplete="new-password" className={inputClass} />
                </Field>
              )}

              {mode === 'sftp' && authMode === 'keypair' && (
                <div className="space-y-3">
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    {keyChoices.map((c) => (
                      <label key={c.id} className="flex items-center gap-1.5 text-[11px] text-text-secondary cursor-pointer select-none">
                        <input type="radio" name="keysrc" checked={keyInputType === c.id} onChange={() => setKeyInputType(c.id)} className="accent-[#00b857]" />
                        {c.label}
                      </label>
                    ))}
                  </div>
                  {keyInputType === 'path' && (
                    <Field label="Private key file" hint="Used where it is; FilePilot keeps only its location.">
                      <div className="flex gap-2">
                        <input type="text" value={privateKeyPath} onChange={(e) => setPrivateKeyPath(e.target.value)} placeholder="~/.ssh/id_ed25519" spellCheck={false} className={inputClass} />
                        <button
                          type="button"
                          onClick={async () => {
                            const picked = await invoke<string | null>('pick_file', { title: 'Choose your private key', directory: '~/.ssh' }).catch(() => null);
                            if (picked) setPrivateKeyPath(picked);
                          }}
                          className="shrink-0 px-3 rounded-lg border border-border bg-surface-3 hover:bg-surface-hover text-[11px] font-semibold text-text-primary cursor-pointer"
                        >
                          Browse…
                        </button>
                      </div>
                    </Field>
                  )}
                  {keyInputType === 'file' && (
                    <label className="flex items-center justify-center gap-1.5 px-3 py-3 border border-dashed border-border hover:border-brand-500 hover:bg-surface-hover rounded-lg cursor-pointer transition-colors text-text-secondary hover:text-text-primary">
                      <KeyRound size={14} className="text-text-muted" />
                      <span className="font-semibold text-xs truncate max-w-[260px]">
                        {privateKeyFilename || (savedSecrets.includes('private_key') ? 'A key is saved — choose a file to replace it' : 'Choose a key file (OpenSSH, PEM or PuTTY .ppk)')}
                      </span>
                      <input type="file" onChange={readFileInto(setPrivateKey, setPrivateKeyFilename)} className="hidden" />
                    </label>
                  )}
                  {keyInputType === 'text' && (
                    <textarea
                      value={privateKey}
                      onChange={(e) => setPrivateKey(e.target.value)}
                      placeholder={savedSecrets.includes('private_key') ? 'A key is saved — paste one to replace it' : 'Paste the key: -----BEGIN … PRIVATE KEY----- (OpenSSH or PEM), or a PuTTY .ppk file\'s text'}
                      className={inputClass + ' h-24 font-mono text-[11px] resize-y'}
                    />
                  )}
                  <Field label="Key passphrase (if it has one)">
                    <input type="password" value={privateKeyPassphrase} onChange={(e) => setPrivateKeyPassphrase(e.target.value)} placeholder={savedSecrets.includes('private_key_passphrase') ? '•••••••• (saved)' : ''} className={inputClass} />
                  </Field>
                </div>
              )}

              {isCloud && preset.protocol === 'gcs' && (
                <div className="space-y-3">
                  <Field label="Service account key file" hint="The JSON key from IAM → Service accounts → Keys.">
                    <input type="text" value={gcsKeyPath} onChange={(e) => setGcsKeyPath(e.target.value)} placeholder="C:\keys\my-project-1234.json" spellCheck={false} className={inputClass} />
                  </Field>
                  <Field label="…or paste the key JSON">
                    <textarea value={password} onChange={(e) => setPassword(e.target.value)} placeholder='{"type": "service_account", ...}' className={inputClass + ' h-20 font-mono text-[11px] resize-y'} />
                  </Field>
                </div>
              )}

              {mode === 'webdav' && (
                <Field label="Bearer token (optional)" hint="For servers that use a token instead of a password.">
                  <input type="password" value={webdavToken} onChange={(e) => setWebdavToken(e.target.value)} className={inputClass} />
                </Field>
              )}

              {mode === 'sftp' && authMode === 'password' && isEdit && (
                <p className="text-[11px] text-text-muted">
                  Tired of passwords? Right-click the connection in the sidebar → <b>Set up key login…</b>
                </p>
              )}
            </FormSection>

            {(mode === 'sftp' || mode === 'ftp' || mode === 'ftps' || isCloud) && (
              <FormSection id="advanced" title="Advanced" hint="Usually not needed.">
                {(mode === 'ftp' || mode === 'ftps') && (
                  <div className="text-left">
                    <label className="block text-xs font-semibold text-text-primary mb-1" htmlFor="ftp-tz">
                      Server time zone
                    </label>
                    <div className="max-w-xs">
                      <Select
                        value={ftpTimeOffset}
                        onChange={setFtpTimeOffset}
                        aria-label="Server time zone"
                        options={TIME_OFFSETS}
                      />
                    </div>
                    <p className="text-[11px] text-text-muted mt-1">
                      Some servers list times in their own clock. FilePilot works it out by itself; set it here if file times look hours off.
                    </p>
                  </div>
                )}
                {mode === 'ftps' && (
                  <label className="flex items-start gap-2 cursor-pointer select-none text-left">
                    <input type="checkbox" checked={ftpsAcceptInvalid} onChange={(e) => setFtpsAcceptInvalid(e.target.checked)} className="accent-[#00b857] mt-0.5" />
                    <span className="text-xs text-text-secondary">
                      Accept self-signed or invalid certificates <span className="text-accent-amber">(insecure)</span>
                      <span className="block text-[11px] text-text-muted">Only for servers you control.</span>
                    </span>
                  </label>
                )}

                {mode === 'sftp' && (
                  <>
                    <label className="flex items-start gap-2 cursor-pointer select-none">
                      <input type="checkbox" checked={jumpEnabled} onChange={(e) => setJumpEnabled(e.target.checked)} className="accent-[#00b857] mt-0.5" />
                      <span>
                        <span className="block text-xs font-semibold text-text-primary">Connect through a jump server (bastion)</span>
                        <span className="block text-[11px] text-text-muted">For servers only reachable from inside a private network.</span>
                      </span>
                    </label>
                    {jumpEnabled && (
                      <div className="space-y-3 pl-6">
                        <div className="flex gap-3">
                          <div className="flex-1">
                            <Field label="Jump server">
                              <input type="text" value={jumpHost} onChange={(e) => setJumpHost(e.target.value)} placeholder="bastion.example.com" className={inputClass} />
                            </Field>
                          </div>
                          <div className="w-24">
                            <Field label="Port">
                              <input type="text" value={jumpPort} onChange={(e) => setJumpPort(e.target.value)} className={inputClass} />
                            </Field>
                          </div>
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                          <Field label="User name">
                            <input type="text" value={jumpUsername} onChange={(e) => setJumpUsername(e.target.value)} placeholder="bastion-user" className={inputClass} />
                          </Field>
                          <Field label="Sign in with">
                            <Select
                              value={jumpAuthMode}
                              onChange={setJumpAuthMode}
                              options={[
                                { value: 'password', label: 'Password' },
                                { value: 'keypair', label: 'SSH key' },
                              ]}
                              aria-label="Jump server sign in"
                            />
                          </Field>
                        </div>
                        {jumpAuthMode === 'password' ? (
                          <Field label="Password">
                            <input type="password" value={jumpPassword} onChange={(e) => setJumpPassword(e.target.value)} className={inputClass} />
                          </Field>
                        ) : (
                          <div className="space-y-2">
                            <div className="flex gap-3 text-[11px]">
                              {(['file', 'text'] as const).map((t) => (
                                <label key={t} className="flex items-center gap-1.5 text-text-secondary cursor-pointer">
                                  <input type="radio" name="jumpkey" checked={jumpKeyInputType === t} onChange={() => setJumpKeyInputType(t)} className="accent-[#00b857]" />
                                  {t === 'file' ? 'Key file' : 'Paste the key'}
                                </label>
                              ))}
                            </div>
                            {jumpKeyInputType === 'file' ? (
                              <label className="flex items-center justify-center gap-1.5 px-3 py-2.5 border border-dashed border-border hover:border-brand-500 hover:bg-surface-hover rounded-lg cursor-pointer text-text-secondary hover:text-text-primary">
                                <KeyRound size={13} className="text-text-muted" />
                                <span className="font-semibold text-xs truncate max-w-[220px]">{jumpPrivateKeyFilename || 'Choose the jump server key'}</span>
                                <input type="file" onChange={readFileInto(setJumpPrivateKey, setJumpPrivateKeyFilename)} className="hidden" />
                              </label>
                            ) : (
                              <textarea value={jumpPrivateKey} onChange={(e) => setJumpPrivateKey(e.target.value)} placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" className={inputClass + ' h-20 font-mono text-[11px] resize-y'} />
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}

                {isCloud && (
                  <div className="grid grid-cols-2 gap-3">
                    <div className="col-span-2">
                      <Field label="Open a sub-folder as the top level (optional)" hint="e.g. backups/2026">
                        <input type="text" value={rootPrefix} onChange={(e) => setRootPrefix(e.target.value)} placeholder="folder/sub-folder" spellCheck={false} className={inputClass} />
                      </Field>
                    </div>
                    {!isDrive && !preset.needsEndpoint && (
                      <div className="col-span-2">
                        <Field label="Custom endpoint (optional)" hint={`Empty = ${effectiveEndpoint() ?? 'the default endpoint'}`}>
                          <input type="text" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder="https://…" spellCheck={false} className={inputClass} />
                        </Field>
                      </div>
                    )}
                    {preset.protocol === 's3' && (
                      <Field label="Addressing style">
                        <Select
                          value={addressing}
                          onChange={setAddressing}
                          options={[
                            { value: 'auto', label: `Default${preset.addressing ? ` (${preset.addressing})` : ''}` },
                            { value: 'path', label: 'Path-style', description: 'endpoint/bucket' },
                            { value: 'virtual', label: 'Virtual-hosted', description: 'bucket.endpoint' },
                          ]}
                          aria-label="Addressing style"
                        />
                      </Field>
                    )}
                    {!isDrive && (
                      <Field label="Parallel parts" hint="Upload parts at once (1–16).">
                        <input type="text" inputMode="numeric" value={concurrency} onChange={(e) => setConcurrency(e.target.value.replace(/[^0-9]/g, ''))} className={inputClass} />
                      </Field>
                    )}
                    {preset.storageClasses && (
                      <Field label="Storage class for uploads">
                        <Select
                          value={storageClass}
                          onChange={setStorageClass}
                          options={[{ value: '', label: 'Bucket default' }, ...preset.storageClasses.map((c) => ({ value: c, label: c }))]}
                          aria-label="Storage class"
                        />
                      </Field>
                    )}
                    {preset.sse && (
                      <Field label="Server-side encryption">
                        <Select value={sse} onChange={setSse} options={[{ value: '', label: 'Bucket default' }, ...preset.sse.map((o) => ({ value: o.value, label: o.label }))]} aria-label="Server-side encryption" />
                      </Field>
                    )}
                    {(sse === 'aws:kms' || sse === 'KMS') && (
                      <div className="col-span-2">
                        <Field label="KMS key ID (optional)" hint="Empty = the provider-managed key.">
                          <input type="text" value={kmsKeyId} onChange={(e) => setKmsKeyId(e.target.value)} spellCheck={false} className={inputClass} />
                        </Field>
                      </div>
                    )}
                    {!isDrive && preset.protocol === 's3' && (
                      <div className="col-span-2">
                        <Field label="Session token (optional)" hint="For temporary STS / SSO credentials.">
                          <input type="password" value={sessionToken} onChange={(e) => setSessionToken(e.target.value)} className={inputClass} />
                        </Field>
                      </div>
                    )}
                    {preset.protocol === 'azureblob' && (
                      <div className="col-span-2">
                        <Field label="SAS token (optional)" hint="Used instead of the account key.">
                          <input type="password" value={azureSas} onChange={(e) => setAzureSas(e.target.value)} placeholder="sv=2024-…&sig=…" className={inputClass} />
                        </Field>
                      </div>
                    )}
                    {isDrive && (
                      <>
                        <div className="col-span-2">
                          <Field
                            label={needsClientId ? 'OAuth client ID' : 'OAuth client ID (optional)'}
                            hint={
                              driveClient?.client_id
                                ? 'Empty = the app saved in FilePilot.'
                                : driveClient?.builtin
                                  ? 'Empty = FilePilot’s built-in app.'
                                  : 'Register an app for FilePilot with the provider (see the README), then paste its client ID.'
                            }
                          >
                            <input type="text" value={oauthClientId} onChange={(e) => setOauthClientId(e.target.value)} placeholder={driveClient?.client_id ?? (preset.protocol === 'googledrive' ? '….apps.googleusercontent.com' : '')} spellCheck={false} className={inputClass} />
                          </Field>
                          {preset.docsUrl && (
                            <button type="button" onClick={() => openUrl(preset.docsUrl!).catch(() => {})} className="mt-1 p-0 bg-transparent border-none cursor-pointer text-[11px] text-brand-500 hover:underline">
                              Open the {preset.label} developer console
                            </button>
                          )}
                        </div>
                        {preset.protocol !== 'onedrive' && (
                          <div className="col-span-2">
                            <Field label="Client secret" hint={preset.protocol === 'googledrive' ? 'Google issues one for desktop apps too; it is required.' : 'Optional: sign-in uses PKCE.'}>
                              <input type="password" value={oauthClientSecret} onChange={(e) => setOauthClientSecret(e.target.value)} disabled={!oauthClientId.trim()} className={inputClass + ' disabled:opacity-50'} />
                            </Field>
                          </div>
                        )}
                        {preset.protocol === 'onedrive' && (
                          <div className="col-span-2">
                            <Field label="Tenant" hint="common (default), organizations, consumers, or your directory ID.">
                              <input type="text" value={msTenant} onChange={(e) => setMsTenant(e.target.value)} placeholder={driveClient?.tenant || 'common'} spellCheck={false} className={inputClass} />
                            </Field>
                          </div>
                        )}
                        {oauthClientId.trim() && (
                          <label className="col-span-2 flex items-center gap-2 cursor-pointer select-none">
                            <input type="checkbox" checked={rememberClient} onChange={(e) => setRememberClient(e.target.checked)} className="accent-[#00b857]" />
                            <span className="text-[11px] text-text-secondary">Use this app for all {preset.label} connections</span>
                          </label>
                        )}
                        <label className="col-span-2 flex items-center gap-2 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={useAccessToken}
                            onChange={(e) => {
                              setUseAccessToken(e.target.checked);
                              setPassword('');
                              setDriveAccount(null);
                            }}
                            className="accent-[#00b857]"
                          />
                          <span className="text-[11px] text-text-secondary">Use an access token instead of signing in</span>
                        </label>
                      </>
                    )}
                  </div>
                )}
              </FormSection>
            )}

            <FormSection id="save" title="Save" hint="Keep it in the sidebar to connect again with one click.">
              {!isEdit && (
                <label className="flex items-center gap-2 cursor-pointer select-none text-xs font-semibold text-text-primary">
                  <input type="checkbox" checked={saveAsProfile} onChange={(e) => setSaveAsProfile(e.target.checked)} className="accent-[#00b857]" />
                  Save this connection
                  <span className="font-normal text-text-muted">(passwords go to the system keychain)</span>
                </label>
              )}
              {(isEdit || saveAsProfile) && (
                <Field label="Name">
                  <input
                    type="text"
                    value={profileName}
                    onChange={(e) => setProfileName(e.target.value)}
                    placeholder={host.trim().replace(/^https?:\/\//, '').split('/')[0] || 'My server'}
                    className={inputClass}
                  />
                </Field>
              )}
              {!isMasterSet && (isEdit || saveAsProfile) && (
                <button type="button" onClick={() => setShowSetupMaster(true)} className="text-[11px] text-brand-500 hover:underline font-semibold cursor-pointer border-none bg-transparent p-0">
                  Protect saved passwords with a master password
                </button>
              )}
            </FormSection>

            {(isEdit || saveAsProfile) && (
              <section data-section="more" aria-label="More settings">
                <button
                  type="button"
                  onClick={() => setMoreOpen((v) => !v)}
                  aria-expanded={moreOpen}
                  className="w-full flex items-center gap-2 py-2 text-left bg-transparent border-none cursor-pointer group"
                >
                  <ChevronRight size={15} className={`text-text-muted transition-transform duration-200 ${moreOpen ? 'rotate-90' : ''}`} />
                  <span className="text-sm font-bold text-text-primary group-hover:text-brand-500">More settings</span>
                  <span className="text-[11px] text-text-muted truncate">
                    {moreOpen ? '' : 'Favourite, group, colour, production, notes' + (isDrive ? '' : ', start folders, website')}
                  </span>
                </button>
                {moreOpen && (
                  <div className="pt-3 pl-6 space-y-6">
                    <div className="grid grid-cols-[1fr_auto] gap-3 items-end">
                      <Field label="Group">
                        <input list="conn-groups" value={extras.folder} onChange={(e) => setExtras({ ...extras, folder: e.target.value })} placeholder="e.g. Clients/Acme" className={inputClass} />
                        <datalist id="conn-groups">
                          {groupNames.map((g) => (
                            <option key={g} value={g} />
                          ))}
                        </datalist>
                      </Field>
                      <label className="flex items-center gap-2 pb-2.5 text-xs text-text-secondary cursor-pointer select-none">
                        <input type="checkbox" checked={extras.favorite} onChange={(e) => setExtras({ ...extras, favorite: e.target.checked })} className="accent-[#00b857]" />
                        <Star size={12} className="text-amber-400" /> Favourite
                      </label>
                    </div>
                    <OrganiseFields value={extras} onChange={setExtras} compact />
                    {!isDrive && <FolderFields value={extras} onChange={setExtras} chmod={mode === 'sftp' || mode === 'ftp' || mode === 'ftps'} />}
                  </div>
                )}
              </section>
            )}
            <button type="submit" hidden />
          </form>
        </div>

        {(connectionError || testSuccess) && (
          <div className="px-5 py-3 border-t border-border shrink-0">
            {connectionError && (
              <div role="alert" className="flex items-start gap-2 p-2.5 rounded-lg bg-accent-red/10 border border-accent-red/30 text-accent-red text-left">
                <AlertCircle size={14} className="shrink-0 mt-0.5" />
                <p className="text-xs leading-relaxed break-words">{connectionError}</p>
              </div>
            )}
            {testSuccess && (
              <div role="status" className="flex items-start gap-2 p-2.5 rounded-lg bg-accent-green/10 border border-accent-green/30 text-accent-green text-left">
                <CheckCircle2 size={14} className="shrink-0 mt-0.5" />
                <p className="text-xs leading-relaxed">{testSuccess}</p>
              </div>
            )}
          </div>
        )}

        <div className="flex items-center gap-2 px-5 py-3 border-t border-border bg-surface-2 shrink-0">
          <button
            type="button"
            onClick={handleTestConnection}
            disabled={(!isDrive && !host) || isConnecting || isTesting}
            className="px-3 py-1.5 rounded-lg text-xs font-bold text-brand-500 hover:bg-brand-500/10 disabled:opacity-30 disabled:pointer-events-none border-none bg-transparent cursor-pointer flex items-center gap-1.5"
          >
            {isTesting ? (
              <>
                <Loader2 size={12} className="animate-spin" /> Testing…
              </>
            ) : (
              'Test connection'
            )}
          </button>
          <div className="flex-1" />
          <button type="button" onClick={onClose} className="px-4 py-1.5 rounded-lg text-xs font-bold text-text-secondary hover:bg-surface-hover border-none bg-transparent cursor-pointer">
            Cancel
          </button>
          {isEdit && (
            <button
              type="button"
              onClick={() => handleSaveEdit(false)}
              disabled={saving || (!isDrive && !host)}
              className="px-4 py-1.5 rounded-lg text-xs font-bold border border-border text-text-primary hover:bg-surface-hover disabled:opacity-50 bg-transparent cursor-pointer"
            >
              Save
            </button>
          )}
          <button
            type="button"
            onClick={() => (isEdit ? handleSaveEdit(true) : handleConnect())}
            disabled={(!isDrive && !host) || isConnecting || saving}
            className="flex items-center gap-1.5 px-5 py-1.5 rounded-lg text-xs font-bold bg-brand-500 hover:bg-brand-600 text-white disabled:opacity-50 disabled:cursor-not-allowed border-none cursor-pointer"
          >
            {isConnecting ? (
              <>
                <Loader2 size={12} className="animate-spin" /> Connecting…
              </>
            ) : isEdit || saveAsProfile ? (
              'Save & connect'
            ) : (
              'Connect'
            )}
          </button>
        </div>
      </div>

      {showSetupMaster && <MasterPasswordModal isOpen={showSetupMaster} onClose={() => setShowSetupMaster(false)} mode="setup" />}
    </div>
  );
}
