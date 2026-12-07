import { ChevronRight, Home } from 'lucide-react';

interface BreadcrumbsProps {
  path: string;
  onNavigate: (path: string) => void;
  separator?: string;
}

export function Breadcrumbs({ path, onNavigate, separator: _separator }: BreadcrumbsProps) {
  // Normalize path separators
  const normalizedPath = path.replace(/\\/g, '/');
  const parts = normalizedPath.split('/').filter(Boolean);

  // Build cumulative paths for each breadcrumb
  const isWindows = path.includes('\\') || /^[A-Z]:/i.test(path);
  const crumbs: { label: string; path: string }[] = [];

  if (path.startsWith('\\\\') && parts.length >= 2) {
    // Network share: "\\server\share" is the root.
    let current = `\\\\${parts[0]}\\${parts[1]}`;
    crumbs.push({ label: current, path: current });
    for (let i = 2; i < parts.length; i++) {
      current = `${current}\\${parts[i]}`;
      crumbs.push({ label: parts[i], path: current });
    }
  } else if (isWindows && parts.length > 0 && /^[A-Z]:$/i.test(parts[0])) {
    // Windows drive root
    crumbs.push({ label: parts[0], path: parts[0] + '\\' });
    let current = parts[0] + '\\';
    for (let i = 1; i < parts.length; i++) {
      current = current + parts[i] + '\\';
      crumbs.push({ label: parts[i], path: current });
    }
  } else {
    // Unix-style
    let current = '/';
    crumbs.push({ label: '/', path: '/' });
    for (const part of parts) {
      current = current === '/' ? `/${part}` : `${current}/${part}`;
      crumbs.push({ label: part, path: current });
    }
  }

  return (
    <div className="flex items-center gap-0.5 min-w-0 overflow-x-auto scrollbar-none">
      <button
        onClick={() => onNavigate(crumbs[0]?.path || (isWindows ? 'C:\\' : '/'))}
        className="p-1 rounded hover:bg-surface-3 text-text-muted hover:text-text-primary
                   transition-colors duration-100 shrink-0"
        title="Go to root"
      >
        <Home size={12} />
      </button>

      {crumbs.map((crumb, i) => (
        <div key={crumb.path} className="flex items-center gap-0.5 shrink-0">
          {i > 0 && (
            <ChevronRight size={10} className="text-text-muted shrink-0" />
          )}
          <button
            onClick={() => onNavigate(crumb.path)}
            className={`px-1.5 py-0.5 rounded text-xs transition-colors duration-100 truncate max-w-32
                        ${i === crumbs.length - 1
                          ? 'text-text-primary font-medium'
                          : 'text-text-muted hover:text-text-primary hover:bg-surface-3'
                        }`}
          >
            {crumb.label}
          </button>
        </div>
      ))}
    </div>
  );
}
