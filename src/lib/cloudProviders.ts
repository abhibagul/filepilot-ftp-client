/**
 * Catalog of cloud storage providers shown in the connection dialog.
 *
 * Each entry maps to one backend protocol (`s3`, `oss`, `cos`, `obs`, `gcs`,
 * `azureblob`, or one of the OAuth drives) plus the option defaults the
 * backend needs. S3-compatible services are presets of the `s3` protocol
 * with their endpoint template.
 */

export type DriveProtocol = 'googledrive' | 'dropbox' | 'onedrive';
export type CloudProtocol = 's3' | 'oss' | 'cos' | 'obs' | 'gcs' | 'azureblob' | DriveProtocol;

export interface RegionOption {
  id: string;
  label: string;
}

export interface CloudProviderPreset {
  id: string;
  label: string;
  /** Short hint shown under the picker. */
  description: string;
  protocol: CloudProtocol;
  /** Endpoint template; `{region}` / `{account}` are substituted. */
  endpoint?: string;
  regions?: RegionOption[];
  defaultRegion?: string;
  /** Region field accepts free text (no fixed list). */
  freeRegion?: boolean;
  /** Region is irrelevant for this service. */
  noRegion?: boolean;
  /** The user must type an endpoint (MinIO, generic S3). */
  needsEndpoint?: boolean;
  /** Needs an account id (Cloudflare R2) or similar value in the endpoint. */
  needsAccountId?: boolean;
  addressing?: 'path' | 'virtual';
  /** Options forced for this service. */
  options?: Record<string, string>;
  labels: {
    bucket: string;
    accessKey: string;
    secretKey: string;
  };
  storageClasses?: string[];
  /** Server-side encryption choices (value sent as `sse`). */
  sse?: { value: string; label: string }[];
  docsUrl?: string;
  /** Personal drive that signs in through the browser (OAuth). */
  oauth?: boolean;
}

const AWS_REGIONS: RegionOption[] = [
  { id: 'us-east-1', label: 'US East (N. Virginia)' },
  { id: 'us-east-2', label: 'US East (Ohio)' },
  { id: 'us-west-1', label: 'US West (N. California)' },
  { id: 'us-west-2', label: 'US West (Oregon)' },
  { id: 'ca-central-1', label: 'Canada (Central)' },
  { id: 'ca-west-1', label: 'Canada West (Calgary)' },
  { id: 'mx-central-1', label: 'Mexico (Central)' },
  { id: 'sa-east-1', label: 'South America (São Paulo)' },
  { id: 'eu-west-1', label: 'Europe (Ireland)' },
  { id: 'eu-west-2', label: 'Europe (London)' },
  { id: 'eu-west-3', label: 'Europe (Paris)' },
  { id: 'eu-central-1', label: 'Europe (Frankfurt)' },
  { id: 'eu-central-2', label: 'Europe (Zurich)' },
  { id: 'eu-north-1', label: 'Europe (Stockholm)' },
  { id: 'eu-south-1', label: 'Europe (Milan)' },
  { id: 'eu-south-2', label: 'Europe (Spain)' },
  { id: 'me-south-1', label: 'Middle East (Bahrain)' },
  { id: 'me-central-1', label: 'Middle East (UAE)' },
  { id: 'il-central-1', label: 'Israel (Tel Aviv)' },
  { id: 'af-south-1', label: 'Africa (Cape Town)' },
  { id: 'ap-south-1', label: 'Asia Pacific (Mumbai)' },
  { id: 'ap-south-2', label: 'Asia Pacific (Hyderabad)' },
  { id: 'ap-east-1', label: 'Asia Pacific (Hong Kong)' },
  { id: 'ap-southeast-1', label: 'Asia Pacific (Singapore)' },
  { id: 'ap-southeast-2', label: 'Asia Pacific (Sydney)' },
  { id: 'ap-southeast-3', label: 'Asia Pacific (Jakarta)' },
  { id: 'ap-southeast-4', label: 'Asia Pacific (Melbourne)' },
  { id: 'ap-southeast-5', label: 'Asia Pacific (Malaysia)' },
  { id: 'ap-southeast-7', label: 'Asia Pacific (Thailand)' },
  { id: 'ap-northeast-1', label: 'Asia Pacific (Tokyo)' },
  { id: 'ap-northeast-2', label: 'Asia Pacific (Seoul)' },
  { id: 'ap-northeast-3', label: 'Asia Pacific (Osaka)' },
  { id: 'cn-north-1', label: 'China (Beijing)' },
  { id: 'cn-northwest-1', label: 'China (Ningxia)' },
  { id: 'us-gov-west-1', label: 'AWS GovCloud (US-West)' },
  { id: 'us-gov-east-1', label: 'AWS GovCloud (US-East)' },
];

/** Alibaba Cloud OSS regions (region id → `oss-<id>.aliyuncs.com`). */
export const OSS_REGIONS: RegionOption[] = [
  { id: 'cn-hangzhou', label: 'China (Hangzhou)' },
  { id: 'cn-shanghai', label: 'China (Shanghai)' },
  { id: 'cn-nanjing', label: 'China (Nanjing - Local Region)' },
  { id: 'cn-fuzhou', label: 'China (Fuzhou - Local Region)' },
  { id: 'cn-wuhan-lr', label: 'China (Wuhan - Local Region)' },
  { id: 'cn-qingdao', label: 'China (Qingdao)' },
  { id: 'cn-beijing', label: 'China (Beijing)' },
  { id: 'cn-zhangjiakou', label: 'China (Zhangjiakou)' },
  { id: 'cn-huhehaote', label: 'China (Hohhot)' },
  { id: 'cn-wulanchabu', label: 'China (Ulanqab)' },
  { id: 'cn-shenzhen', label: 'China (Shenzhen)' },
  { id: 'cn-heyuan', label: 'China (Heyuan)' },
  { id: 'cn-guangzhou', label: 'China (Guangzhou)' },
  { id: 'cn-chengdu', label: 'China (Chengdu)' },
  { id: 'cn-hongkong', label: 'China (Hong Kong)' },
  { id: 'ap-northeast-1', label: 'Japan (Tokyo)' },
  { id: 'ap-northeast-2', label: 'South Korea (Seoul)' },
  { id: 'ap-southeast-1', label: 'Singapore' },
  { id: 'ap-southeast-3', label: 'Malaysia (Kuala Lumpur)' },
  { id: 'ap-southeast-5', label: 'Indonesia (Jakarta)' },
  { id: 'ap-southeast-6', label: 'Philippines (Manila)' },
  { id: 'ap-southeast-7', label: 'Thailand (Bangkok)' },
  { id: 'eu-central-1', label: 'Germany (Frankfurt)' },
  { id: 'eu-west-1', label: 'UK (London)' },
  { id: 'us-west-1', label: 'US (Silicon Valley)' },
  { id: 'us-east-1', label: 'US (Virginia)' },
  { id: 'na-south-1', label: 'Mexico' },
  { id: 'me-east-1', label: 'UAE (Dubai)' },
  { id: 'me-central-1', label: 'Saudi Arabia (Riyadh)' },
];

const COS_REGIONS: RegionOption[] = [
  { id: 'ap-beijing', label: 'Beijing' },
  { id: 'ap-nanjing', label: 'Nanjing' },
  { id: 'ap-shanghai', label: 'Shanghai' },
  { id: 'ap-guangzhou', label: 'Guangzhou' },
  { id: 'ap-chengdu', label: 'Chengdu' },
  { id: 'ap-chongqing', label: 'Chongqing' },
  { id: 'ap-hongkong', label: 'Hong Kong' },
  { id: 'ap-singapore', label: 'Singapore' },
  { id: 'ap-jakarta', label: 'Jakarta' },
  { id: 'ap-seoul', label: 'Seoul' },
  { id: 'ap-bangkok', label: 'Bangkok' },
  { id: 'ap-tokyo', label: 'Tokyo' },
  { id: 'na-siliconvalley', label: 'Silicon Valley' },
  { id: 'na-ashburn', label: 'Virginia' },
  { id: 'sa-saopaulo', label: 'São Paulo' },
  { id: 'eu-frankfurt', label: 'Frankfurt' },
];

const OBS_REGIONS: RegionOption[] = [
  { id: 'cn-north-4', label: 'CN North-Beijing4' },
  { id: 'cn-north-1', label: 'CN North-Beijing1' },
  { id: 'cn-east-3', label: 'CN East-Shanghai1' },
  { id: 'cn-east-2', label: 'CN East-Shanghai2' },
  { id: 'cn-south-1', label: 'CN South-Guangzhou' },
  { id: 'cn-southwest-2', label: 'CN Southwest-Guiyang1' },
  { id: 'ap-southeast-1', label: 'CN-Hong Kong' },
  { id: 'ap-southeast-2', label: 'AP-Bangkok' },
  { id: 'ap-southeast-3', label: 'AP-Singapore' },
  { id: 'ap-southeast-4', label: 'AP-Jakarta' },
  { id: 'af-south-1', label: 'AF-Johannesburg' },
  { id: 'la-north-2', label: 'LA-Mexico City2' },
  { id: 'sa-brazil-1', label: 'LA-São Paulo1' },
  { id: 'la-south-2', label: 'LA-Santiago' },
  { id: 'tr-west-1', label: 'TR-Istanbul' },
  { id: 'me-east-1', label: 'ME-Riyadh' },
];

const WASABI_REGIONS: RegionOption[] = [
  { id: 'us-east-1', label: 'US East 1 (N. Virginia)' },
  { id: 'us-east-2', label: 'US East 2 (N. Virginia)' },
  { id: 'us-central-1', label: 'US Central 1 (Texas)' },
  { id: 'us-west-1', label: 'US West 1 (Oregon)' },
  { id: 'us-west-2', label: 'US West 2 (San Jose)' },
  { id: 'ca-central-1', label: 'CA Central 1 (Toronto)' },
  { id: 'eu-central-1', label: 'EU Central 1 (Amsterdam)' },
  { id: 'eu-central-2', label: 'EU Central 2 (Frankfurt)' },
  { id: 'eu-west-1', label: 'EU West 1 (London)' },
  { id: 'eu-west-2', label: 'EU West 2 (Paris)' },
  { id: 'eu-west-3', label: 'EU West 3 (London)' },
  { id: 'eu-south-1', label: 'EU South 1 (Milan)' },
  { id: 'ap-northeast-1', label: 'AP Northeast 1 (Tokyo)' },
  { id: 'ap-northeast-2', label: 'AP Northeast 2 (Osaka)' },
  { id: 'ap-southeast-1', label: 'AP Southeast 1 (Singapore)' },
  { id: 'ap-southeast-2', label: 'AP Southeast 2 (Sydney)' },
];

const DO_REGIONS: RegionOption[] = [
  { id: 'nyc3', label: 'New York 3' },
  { id: 'sfo2', label: 'San Francisco 2' },
  { id: 'sfo3', label: 'San Francisco 3' },
  { id: 'ams3', label: 'Amsterdam 3' },
  { id: 'fra1', label: 'Frankfurt 1' },
  { id: 'lon1', label: 'London 1' },
  { id: 'sgp1', label: 'Singapore 1' },
  { id: 'syd1', label: 'Sydney 1' },
  { id: 'blr1', label: 'Bangalore 1' },
  { id: 'tor1', label: 'Toronto 1' },
  { id: 'atl1', label: 'Atlanta 1' },
];

const B2_REGIONS: RegionOption[] = [
  { id: 'us-west-000', label: 'US West (000)' },
  { id: 'us-west-001', label: 'US West (001)' },
  { id: 'us-west-002', label: 'US West (002)' },
  { id: 'us-west-004', label: 'US West (004)' },
  { id: 'us-east-005', label: 'US East (005)' },
  { id: 'eu-central-003', label: 'EU Central (003)' },
  { id: 'ca-east-006', label: 'CA East (006)' },
];

const SCALEWAY_REGIONS: RegionOption[] = [
  { id: 'fr-par', label: 'Paris' },
  { id: 'nl-ams', label: 'Amsterdam' },
  { id: 'pl-waw', label: 'Warsaw' },
];

const LINODE_REGIONS: RegionOption[] = [
  { id: 'us-east-1', label: 'Newark, NJ' },
  { id: 'us-southeast-1', label: 'Atlanta, GA' },
  { id: 'us-ord-1', label: 'Chicago, IL' },
  { id: 'us-iad-1', label: 'Washington, DC' },
  { id: 'us-sea-1', label: 'Seattle, WA' },
  { id: 'us-lax-1', label: 'Los Angeles, CA' },
  { id: 'us-mia-1', label: 'Miami, FL' },
  { id: 'eu-central-1', label: 'Frankfurt' },
  { id: 'fr-par-1', label: 'Paris' },
  { id: 'nl-ams-1', label: 'Amsterdam' },
  { id: 'se-sto-1', label: 'Stockholm' },
  { id: 'it-mil-1', label: 'Milan' },
  { id: 'gb-lon-1', label: 'London' },
  { id: 'ap-south-1', label: 'Singapore' },
  { id: 'in-maa-1', label: 'Chennai' },
  { id: 'jp-osa-1', label: 'Osaka' },
  { id: 'id-cgk-1', label: 'Jakarta' },
  { id: 'br-gru-1', label: 'São Paulo' },
];

const S3_LABELS = { bucket: 'Bucket', accessKey: 'Access Key ID', secretKey: 'Secret Access Key' };

export const CLOUD_PROVIDERS: CloudProviderPreset[] = [
  {
    id: 'aws',
    label: 'Amazon S3',
    description: 'AWS S3 — region is auto-detected when left empty.',
    protocol: 's3',
    regions: AWS_REGIONS,
    defaultRegion: '',
    labels: S3_LABELS,
    storageClasses: ['STANDARD', 'INTELLIGENT_TIERING', 'STANDARD_IA', 'ONEZONE_IA', 'GLACIER_IR', 'GLACIER', 'DEEP_ARCHIVE', 'REDUCED_REDUNDANCY'],
    sse: [
      { value: 'AES256', label: 'SSE-S3 (AES-256)' },
      { value: 'aws:kms', label: 'SSE-KMS' },
    ],
  },
  {
    id: 'aliyun',
    label: 'Alibaba Cloud OSS',
    description: 'Aliyun Object Storage Service (native OSS API, V4 signing).',
    protocol: 'oss',
    regions: OSS_REGIONS,
    defaultRegion: 'cn-hangzhou',
    labels: { bucket: 'Bucket', accessKey: 'AccessKey ID', secretKey: 'AccessKey Secret' },
    sse: [
      { value: 'AES256', label: 'OSS-managed (AES-256)' },
      { value: 'KMS', label: 'KMS' },
    ],
  },
  {
    id: 'tencent',
    label: 'Tencent Cloud COS',
    description: 'Cloud Object Storage. Bucket names include the APPID (name-1250000000).',
    protocol: 'cos',
    regions: COS_REGIONS,
    defaultRegion: 'ap-guangzhou',
    labels: { bucket: 'Bucket (name-APPID)', accessKey: 'SecretId', secretKey: 'SecretKey' },
  },
  {
    id: 'huawei',
    label: 'Huawei Cloud OBS',
    description: 'Object Storage Service.',
    protocol: 'obs',
    regions: OBS_REGIONS,
    defaultRegion: 'cn-north-4',
    labels: { bucket: 'Bucket', accessKey: 'Access Key (AK)', secretKey: 'Secret Key (SK)' },
  },
  {
    id: 'gcs',
    label: 'Google Cloud Storage',
    description: 'Authenticates with a service-account JSON key.',
    protocol: 'gcs',
    noRegion: true,
    labels: { bucket: 'Bucket', accessKey: '', secretKey: 'Service account JSON' },
    storageClasses: ['STANDARD', 'NEARLINE', 'COLDLINE', 'ARCHIVE'],
  },
  {
    id: 'azure',
    label: 'Azure Blob Storage',
    description: 'Account key or SAS token.',
    protocol: 'azureblob',
    noRegion: true,
    labels: { bucket: 'Container', accessKey: 'Storage account name', secretKey: 'Account key' },
  },
  {
    id: 'r2',
    label: 'Cloudflare R2',
    description: 'S3-compatible, no egress fees.',
    protocol: 's3',
    endpoint: 'https://{account}.r2.cloudflarestorage.com',
    needsAccountId: true,
    noRegion: true,
    options: { region: 'auto' },
    labels: S3_LABELS,
  },
  {
    id: 'b2',
    label: 'Backblaze B2',
    description: 'S3-compatible API. Use an application key.',
    protocol: 's3',
    endpoint: 'https://s3.{region}.backblazeb2.com',
    regions: B2_REGIONS,
    defaultRegion: 'us-west-004',
    labels: { bucket: 'Bucket', accessKey: 'keyID', secretKey: 'applicationKey' },
  },
  {
    id: 'wasabi',
    label: 'Wasabi',
    description: 'Hot cloud storage, S3-compatible.',
    protocol: 's3',
    endpoint: 'https://s3.{region}.wasabisys.com',
    regions: WASABI_REGIONS,
    defaultRegion: 'us-east-1',
    labels: S3_LABELS,
  },
  {
    id: 'do',
    label: 'DigitalOcean Spaces',
    description: 'S3-compatible object storage.',
    protocol: 's3',
    endpoint: 'https://{region}.digitaloceanspaces.com',
    regions: DO_REGIONS,
    defaultRegion: 'nyc3',
    options: { region: 'us-east-1' },
    labels: { bucket: 'Space name', accessKey: 'Access Key', secretKey: 'Secret Key' },
  },
  {
    id: 'aliyun-s3',
    label: 'Alibaba Cloud OSS (S3 API)',
    description: 'OSS through its S3-compatible API, for tools that need it.',
    protocol: 's3',
    endpoint: 'https://s3.oss-{region}.aliyuncs.com',
    regions: OSS_REGIONS,
    defaultRegion: 'cn-hangzhou',
    addressing: 'virtual',
    options: { disable_batch_delete: 'true' },
    labels: { bucket: 'Bucket', accessKey: 'AccessKey ID', secretKey: 'AccessKey Secret' },
  },
  {
    id: 'idrive',
    label: 'IDrive e2',
    description: 'Use the endpoint shown in your e2 console.',
    protocol: 's3',
    needsEndpoint: true,
    freeRegion: true,
    labels: S3_LABELS,
  },
  {
    id: 'scaleway',
    label: 'Scaleway Object Storage',
    description: 'S3-compatible, EU regions.',
    protocol: 's3',
    endpoint: 'https://s3.{region}.scw.cloud',
    regions: SCALEWAY_REGIONS,
    defaultRegion: 'fr-par',
    labels: S3_LABELS,
  },
  {
    id: 'linode',
    label: 'Akamai / Linode Object Storage',
    description: 'S3-compatible.',
    protocol: 's3',
    endpoint: 'https://{region}.linodeobjects.com',
    regions: LINODE_REGIONS,
    defaultRegion: 'us-east-1',
    labels: S3_LABELS,
  },
  {
    id: 'storj',
    label: 'Storj DCS',
    description: 'Decentralized storage via the S3 gateway.',
    protocol: 's3',
    endpoint: 'https://gateway.storjshare.io',
    noRegion: true,
    options: { region: 'us-east-1' },
    labels: S3_LABELS,
  },
  {
    id: 'oracle',
    label: 'Oracle Cloud (OCI)',
    description: 'S3 compatibility API. Needs your tenancy namespace.',
    protocol: 's3',
    endpoint: 'https://{account}.compat.objectstorage.{region}.oraclecloud.com',
    needsAccountId: true,
    freeRegion: true,
    defaultRegion: 'us-ashburn-1',
    labels: { bucket: 'Bucket', accessKey: 'Customer secret key: Access Key', secretKey: 'Secret Key' },
  },
  {
    id: 'minio',
    label: 'MinIO / Other S3-compatible',
    description: 'Ceph, MinIO, SeaweedFS, Garage, NAS appliances…',
    protocol: 's3',
    needsEndpoint: true,
    freeRegion: true,
    defaultRegion: 'us-east-1',
    addressing: 'path',
    labels: S3_LABELS,
  },
  {
    id: 'googledrive',
    label: 'Google Drive',
    description: 'Sign in with your Google account. Shared drives are not included.',
    protocol: 'googledrive',
    noRegion: true,
    oauth: true,
    labels: { bucket: '', accessKey: '', secretKey: 'Access token' },
    docsUrl: 'https://console.cloud.google.com/apis/credentials',
  },
  {
    id: 'dropbox',
    label: 'Dropbox',
    description: 'Sign in with your Dropbox account.',
    protocol: 'dropbox',
    noRegion: true,
    oauth: true,
    labels: { bucket: '', accessKey: '', secretKey: 'Access token' },
    docsUrl: 'https://www.dropbox.com/developers/apps',
  },
  {
    id: 'onedrive',
    label: 'Microsoft OneDrive',
    description: 'Personal, Microsoft 365 work or school accounts.',
    protocol: 'onedrive',
    noRegion: true,
    oauth: true,
    labels: { bucket: '', accessKey: '', secretKey: 'Access token' },
    docsUrl: 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
  },
];

export const DRIVE_PROTOCOLS: DriveProtocol[] = ['googledrive', 'dropbox', 'onedrive'];

export function isDriveProtocol(protocol: string): protocol is DriveProtocol {
  return (DRIVE_PROTOCOLS as string[]).includes(protocol);
}

export function findCloudProvider(id: string | undefined): CloudProviderPreset | undefined {
  return CLOUD_PROVIDERS.find((p) => p.id === id);
}

/** Fill an endpoint template. */
export function resolveEndpoint(template: string, region: string, account: string): string {
  return template.replace('{region}', region.trim()).replace('{account}', account.trim());
}

/** Guess the preset of a saved profile (for editing / display). */
export function presetForProfile(protocol: string, options: Record<string, string> = {}): CloudProviderPreset | undefined {
  if (options.provider_preset) {
    const p = findCloudProvider(options.provider_preset);
    if (p) return p;
  }
  return CLOUD_PROVIDERS.find((p) => p.protocol === protocol && !p.endpoint && !p.needsEndpoint);
}

export const CLOUD_PROTOCOLS: string[] = ['s3', 'oss', 'cos', 'obs', 'gcs', 'azureblob', ...DRIVE_PROTOCOLS];

export function isCloudProtocol(protocol: string): boolean {
  return CLOUD_PROTOCOLS.includes(protocol);
}
