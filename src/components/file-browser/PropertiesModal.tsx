import { FolderOpen, HardDrive, Calendar, BarChart3, PieChart, FileText } from 'lucide-react';
import type { RemoteEntry } from '../../types/file';

interface PropertiesModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentPath: string;
  protocol: string;
  entries: RemoteEntry[];
}

export function PropertiesModal({
  isOpen,
  onClose,
  currentPath,
  protocol,
  entries,
}: PropertiesModalProps) {
  if (!isOpen) return null;

  // Filter out parent directories
  const validEntries = entries.filter((e) => e.path !== 'PARENT_DIR');
  const fileEntries = validEntries.filter((e) => e.entry_type === 'file');
  const folderEntries = validEntries.filter((e) => e.entry_type === 'directory');

  const fileCount = fileEntries.length;
  const folderCount = folderEntries.length;

  let totalSizeBytes = 0;
  let largestFile: RemoteEntry | null = null;
  let newestFile: RemoteEntry | null = null;
  let oldestFile: RemoteEntry | null = null;

  // Extensions categorization mapping
  const docExts = ['pdf', 'doc', 'docx', 'txt', 'md', 'xls', 'xlsx', 'ppt', 'pptx', 'epub', 'csv'];
  const imgExts = ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'ico'];
  const mediaExts = ['mp3', 'mp4', 'wav', 'mkv', 'avi', 'mov', 'flac', 'ogg'];
  const archiveExts = ['zip', 'tar', 'gz', 'rar', '7z', 'tgz', 'bz2'];
  const codeExts = ['js', 'ts', 'tsx', 'jsx', 'rs', 'py', 'go', 'html', 'css', 'json', 'xml', 'yaml', 'yml', 'sql', 'sh', 'c', 'cpp', 'h', 'java'];

  const typeCounts = {
    documents: 0,
    images: 0,
    media: 0,
    archives: 0,
    code: 0,
    others: 0,
  };

  const typeSizes = {
    documents: 0,
    images: 0,
    media: 0,
    archives: 0,
    code: 0,
    others: 0,
  };

  // Size distribution buckets
  const sizeBuckets = {
    tiny: { count: 0, size: 0, label: 'Tiny (< 100 KB)' },
    small: { count: 0, size: 0, label: 'Small (100 KB - 1 MB)' },
    medium: { count: 0, size: 0, label: 'Medium (1 MB - 10 MB)' },
    large: { count: 0, size: 0, label: 'Large (10 MB - 100 MB)' },
    huge: { count: 0, size: 0, label: 'Huge (> 100 MB)' },
  };

  fileEntries.forEach((file) => {
    const size = file.size || 0;
    totalSizeBytes += size;

    // Largest File check
    if (!largestFile || size > (largestFile.size || 0)) {
      largestFile = file;
    }

    // Modification dates check
    if (file.modified) {
      const fileDate = new Date(file.modified);
      if (!newestFile || (newestFile.modified && new Date(newestFile.modified) < fileDate)) {
        newestFile = file;
      }
      if (!oldestFile || (oldestFile.modified && new Date(oldestFile.modified) > fileDate)) {
        oldestFile = file;
      }
    }

    // Categorization by extension
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    if (docExts.includes(ext)) {
      typeCounts.documents++;
      typeSizes.documents += size;
    } else if (imgExts.includes(ext)) {
      typeCounts.images++;
      typeSizes.images += size;
    } else if (mediaExts.includes(ext)) {
      typeCounts.media++;
      typeSizes.media += size;
    } else if (archiveExts.includes(ext)) {
      typeCounts.archives++;
      typeSizes.archives += size;
    } else if (codeExts.includes(ext)) {
      typeCounts.code++;
      typeSizes.code += size;
    } else {
      typeCounts.others++;
      typeSizes.others += size;
    }

    // Size buckets allocation
    if (size < 100 * 1024) {
      sizeBuckets.tiny.count++;
      sizeBuckets.tiny.size += size;
    } else if (size < 1024 * 1024) {
      sizeBuckets.small.count++;
      sizeBuckets.small.size += size;
    } else if (size < 10 * 1024 * 1024) {
      sizeBuckets.medium.count++;
      sizeBuckets.medium.size += size;
    } else if (size < 100 * 1024 * 1024) {
      sizeBuckets.large.count++;
      sizeBuckets.large.size += size;
    } else {
      sizeBuckets.huge.count++;
      sizeBuckets.huge.size += size;
    }
  });

  // Formatting helpers
  const formatBytes = (bytes: number) => {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  const formatDate = (dateStr?: string) => {
    if (!dateStr) return '—';
    return new Date(dateStr).toLocaleString(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  };

  // Percentages calculations
  const totalFilesSize = totalSizeBytes || 1; // avoid division by 0
  const percentages = {
    documents: (typeSizes.documents / totalFilesSize) * 100,
    images: (typeSizes.images / totalFilesSize) * 100,
    media: (typeSizes.media / totalFilesSize) * 100,
    archives: (typeSizes.archives / totalFilesSize) * 100,
    code: (typeSizes.code / totalFilesSize) * 100,
    others: (typeSizes.others / totalFilesSize) * 100,
  };

  const maxBucketCount = Math.max(
    ...Object.values(sizeBuckets).map((b) => b.count),
    1
  );

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-55 flex items-center justify-center bg-black/85 backdrop-blur-md p-4 animate-fade-in">
      <div className="relative flex flex-col w-full max-w-2xl bg-surface-1/90 border border-border/80 rounded-2xl shadow-2xl overflow-hidden p-6 text-xs text-text-primary max-h-[90vh]">
        
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border/50 pb-4 mb-4">
          <div className="flex items-center gap-2.5">
            <div className="p-2.5 bg-brand-500/10 rounded-xl border border-brand-500/20 text-brand-500">
              <FolderOpen size={18} />
            </div>
            <div>
              <h3 className="text-base font-bold text-text-primary tracking-wide">Directory Analysis</h3>
              <span className="text-[11px] text-text-muted select-all block truncate max-w-md font-mono mt-0.5">
                {currentPath}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="px-2 py-0.5 rounded-full bg-surface-2 border border-border text-[11px] font-semibold tracking-wider text-text-muted uppercase">
              {protocol}
            </span>
          </div>
        </div>

        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto space-y-5 pr-1 py-1">
          
          {/* Quick Metrics Cards */}
          <div className="grid grid-cols-3 gap-3">
            <div className="bg-surface-2/60 border border-border/40 p-3 rounded-xl flex flex-col justify-between">
              <span className="text-[11px] text-text-muted uppercase font-bold tracking-wider">Total Size</span>
              <span className="text-lg font-extrabold text-transparent bg-clip-text bg-gradient-to-r from-emerald-400 to-teal-500 mt-1">
                {formatBytes(totalSizeBytes)}
              </span>
            </div>
            <div className="bg-surface-2/60 border border-border/40 p-3 rounded-xl flex flex-col justify-between">
              <span className="text-[11px] text-text-muted uppercase font-bold tracking-wider">Folders</span>
              <span className="text-lg font-extrabold text-transparent bg-clip-text bg-gradient-to-r from-blue-400 to-sky-500 mt-1">
                {folderCount}
              </span>
            </div>
            <div className="bg-surface-2/60 border border-border/40 p-3 rounded-xl flex flex-col justify-between">
              <span className="text-[11px] text-text-muted uppercase font-bold tracking-wider">Files</span>
              <span className="text-lg font-extrabold text-transparent bg-clip-text bg-gradient-to-r from-purple-400 to-pink-500 mt-1">
                {fileCount}
              </span>
            </div>
          </div>

          {/* Segmented Distribution Bar (Extension distribution) */}
          <div className="bg-surface-2/40 border border-border/30 p-4 rounded-xl space-y-3">
            <div className="flex items-center gap-1.5 border-b border-border/20 pb-2">
              <PieChart size={14} className="text-brand-500" />
              <span className="font-bold text-[11px] text-text-secondary uppercase tracking-wider">File Type Storage Distribution</span>
            </div>
            
            {/* Visual segmented Bar */}
            <div className="h-4.5 w-full rounded-lg bg-surface-3 flex overflow-hidden border border-border/50">
              {percentages.documents > 0 && (
                <div
                  style={{ width: `${percentages.documents}%` }}
                  className="bg-gradient-to-r from-emerald-400 to-emerald-500 h-full hover:opacity-90 transition-opacity"
                  title={`Documents: ${formatBytes(typeSizes.documents)} (${percentages.documents.toFixed(1)}%)`}
                />
              )}
              {percentages.images > 0 && (
                <div
                  style={{ width: `${percentages.images}%` }}
                  className="bg-gradient-to-r from-sky-400 to-sky-500 h-full hover:opacity-90 transition-opacity"
                  title={`Images: ${formatBytes(typeSizes.images)} (${percentages.images.toFixed(1)}%)`}
                />
              )}
              {percentages.media > 0 && (
                <div
                  style={{ width: `${percentages.media}%` }}
                  className="bg-gradient-to-r from-amber-400 to-amber-500 h-full hover:opacity-90 transition-opacity"
                  title={`Media: ${formatBytes(typeSizes.media)} (${percentages.media.toFixed(1)}%)`}
                />
              )}
              {percentages.archives > 0 && (
                <div
                  style={{ width: `${percentages.archives}%` }}
                  className="bg-gradient-to-r from-rose-400 to-rose-500 h-full hover:opacity-90 transition-opacity"
                  title={`Archives: ${formatBytes(typeSizes.archives)} (${percentages.archives.toFixed(1)}%)`}
                />
              )}
              {percentages.code > 0 && (
                <div
                  style={{ width: `${percentages.code}%` }}
                  className="bg-gradient-to-r from-purple-400 to-purple-500 h-full hover:opacity-90 transition-opacity"
                  title={`Code/Data: ${formatBytes(typeSizes.code)} (${percentages.code.toFixed(1)}%)`}
                />
              )}
              {percentages.others > 0 && (
                <div
                  style={{ width: `${percentages.others}%` }}
                  className="bg-gradient-to-r from-gray-400 to-gray-500 h-full hover:opacity-90 transition-opacity"
                  title={`Others: ${formatBytes(typeSizes.others)} (${percentages.others.toFixed(1)}%)`}
                />
              )}
              {totalSizeBytes === 0 && (
                <div className="w-full h-full bg-surface-3 flex items-center justify-center text-[11px] text-text-muted">
                  No files inside directory
                </div>
              )}
            </div>

            {/* Colors legend */}
            <div className="grid grid-cols-3 gap-y-2 gap-x-4 pt-1 text-[11px]">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 block shrink-0" />
                <span className="text-text-secondary truncate">
                  Docs: <strong className="font-semibold text-text-primary">{formatBytes(typeSizes.documents)}</strong> ({typeCounts.documents})
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-sky-500 block shrink-0" />
                <span className="text-text-secondary truncate">
                  Images: <strong className="font-semibold text-text-primary">{formatBytes(typeSizes.images)}</strong> ({typeCounts.images})
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-amber-500 block shrink-0" />
                <span className="text-text-secondary truncate">
                  Media: <strong className="font-semibold text-text-primary">{formatBytes(typeSizes.media)}</strong> ({typeCounts.media})
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-rose-500 block shrink-0" />
                <span className="text-text-secondary truncate">
                  Archives: <strong className="font-semibold text-text-primary">{formatBytes(typeSizes.archives)}</strong> ({typeCounts.archives})
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-purple-500 block shrink-0" />
                <span className="text-text-secondary truncate">
                  Code: <strong className="font-semibold text-text-primary">{formatBytes(typeSizes.code)}</strong> ({typeCounts.code})
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-gray-500 block shrink-0" />
                <span className="text-text-secondary truncate">
                  Others: <strong className="font-semibold text-text-primary">{formatBytes(typeSizes.others)}</strong> ({typeCounts.others})
                </span>
              </div>
            </div>
          </div>

          {/* Size range distribution bar chart */}
          <div className="bg-surface-2/40 border border-border/30 p-4 rounded-xl space-y-3.5">
            <div className="flex items-center gap-1.5 border-b border-border/20 pb-2">
              <BarChart3 size={14} className="text-brand-500" />
              <span className="font-bold text-[11px] text-text-secondary uppercase tracking-wider">File Size Range Analysis</span>
            </div>

            <div className="space-y-2.5 pt-1">
              {Object.entries(sizeBuckets).map(([key, bucket]) => {
                const percentage = (bucket.count / maxBucketCount) * 100;
                return (
                  <div key={key} className="space-y-1">
                    <div className="flex items-center justify-between text-[11px] text-text-secondary">
                      <span className="font-medium text-text-primary">{bucket.label}</span>
                      <span>
                        <strong className="text-text-primary">{bucket.count}</strong> files ({formatBytes(bucket.size)})
                      </span>
                    </div>
                    <div className="h-2 w-full bg-surface-3 rounded-full overflow-hidden border border-border/20">
                      <div
                        style={{ width: `${percentage}%` }}
                        className="h-full bg-gradient-to-r from-brand-500 to-emerald-400 rounded-full transition-all duration-500 ease-out"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Advanced insights */}
          <div className="bg-surface-2/40 border border-border/30 p-4 rounded-xl space-y-3">
            <div className="flex items-center gap-1.5 border-b border-border/20 pb-2">
              <HardDrive size={14} className="text-brand-500" />
              <span className="font-bold text-[11px] text-text-secondary uppercase tracking-wider">Advanced Directory Insights</span>
            </div>

            <div className="space-y-2.5 text-[11px] text-text-secondary">
              <div className="flex justify-between items-start gap-4">
                <span className="flex items-center gap-1.5 shrink-0">
                  <FileText size={12} className="text-brand-400" />
                  <span>Largest File:</span>
                </span>
                <span className="font-semibold text-text-primary select-all text-right truncate max-w-sm">
                  {largestFile ? `${(largestFile as RemoteEntry).name} (${formatBytes((largestFile as RemoteEntry).size || 0)})` : '—'}
                </span>
              </div>
              <div className="flex justify-between items-start gap-4">
                <span className="flex items-center gap-1.5 shrink-0">
                  <Calendar size={12} className="text-emerald-400" />
                  <span>Newest File:</span>
                </span>
                <span className="font-semibold text-text-primary text-right select-all truncate max-w-sm">
                  {newestFile ? `${(newestFile as RemoteEntry).name} (${formatDate((newestFile as RemoteEntry).modified)})` : '—'}
                </span>
              </div>
              <div className="flex justify-between items-start gap-4">
                <span className="flex items-center gap-1.5 shrink-0">
                  <Calendar size={12} className="text-amber-400" />
                  <span>Oldest File:</span>
                </span>
                <span className="font-semibold text-text-primary text-right select-all truncate max-w-sm">
                  {oldestFile ? `${(oldestFile as RemoteEntry).name} (${formatDate((oldestFile as RemoteEntry).modified)})` : '—'}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-end gap-2 border-t border-border/50 pt-4 mt-4">
          <button
            data-dialog-close
            onClick={onClose}
            className="px-4 py-2 bg-brand-600 hover:bg-brand-500 text-white font-bold rounded-lg cursor-pointer transition-colors border-none text-[11px]"
          >
            Close Analysis
          </button>
        </div>
      </div>
    </div>
  );
}
