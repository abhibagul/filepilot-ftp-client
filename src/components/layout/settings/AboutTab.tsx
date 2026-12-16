// Settings → About and Credits.
import { ExternalLink, Heart } from 'lucide-react';
import { UpdatesCard, DiagnosticsCard } from '../MaintenanceCards';

export function AboutTab() {
  return (
    <div className="flex-1 overflow-y-auto p-6 md:p-8 space-y-6 animate-fade-in text-left">
      <div className="flex flex-col items-center text-center p-6 bg-surface-3 border border-border rounded-2xl shadow-sm space-y-4">
        <img src="/filepilotico.png" alt="FilePilot" className="w-16 h-16 object-contain" />
        <div className="space-y-1">
          <h3 className="text-lg font-extrabold text-text-primary tracking-tight">FilePilot Client</h3>
          <p className="text-xs text-[#00b857] font-semibold tracking-wider uppercase">FTP & SFTP Client • v{__APP_VERSION__}</p>
        </div>
        <p className="text-xs text-text-secondary leading-relaxed max-w-md">
          A next-generation, high-performance transfer client. Designed with robust multi-threaded engines, local sandboxed automation scripts, and hardware security boundaries.
        </p>
      </div>

      <UpdatesCard />
      <DiagnosticsCard />

      <div className="bg-surface-3 border border-border rounded-2xl p-5 shadow-sm space-y-4">
        <h4 className="text-xs font-extrabold text-text-primary uppercase tracking-wider">
          Author Details
        </h4>
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 p-4 rounded-xl bg-surface-1 border border-border">
          <div>
            <p className="text-sm font-bold text-text-primary">Abhishek Bagul</p>
            <p className="text-xs text-text-muted">Lead Developer & Architect</p>
          </div>
          <a
            href="https://github.com/abhibagul"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-text-primary bg-surface-2 hover:bg-surface-hover rounded-xl border border-border hover:border-slate-600 transition-all cursor-pointer shadow-sm select-none"
          >
            <span>github.com/abhibagul</span>
            <ExternalLink size={12} />
          </a>
        </div>
      </div>
    </div>
  );
}

export function CreditsTab() {
  return (
    <div className="flex-1 overflow-y-auto p-6 md:p-8 space-y-6 animate-fade-in text-left">
      <div className="bg-surface-3 border border-border p-5 rounded-2xl shadow-sm space-y-3">
        <div className="flex items-center gap-2">
          <Heart size={16} className="text-red-500 fill-current animate-pulse" />
          <h4 className="text-xs font-extrabold text-text-primary uppercase tracking-wider">
            Dependencies & Open Source Projects
          </h4>
        </div>
        <p className="text-xs text-text-secondary leading-relaxed">
          FilePilot is built upon the shoulders of giants. We sincerely thank the developers of the following open-source projects that form the core foundations of this application:
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="p-4 bg-surface-3 border border-border rounded-2xl space-y-1">
          <h5 className="font-bold text-text-primary text-xs">Tauri Framework</h5>
          <p className="text-[11px] text-text-secondary leading-relaxed">Powers the lightweight application shell, OS window layers, and secure native command IPC channels.</p>
        </div>
        <div className="p-4 bg-surface-3 border border-border rounded-2xl space-y-1">
          <h5 className="font-bold text-text-primary text-xs">React & TypeScript</h5>
          <p className="text-[11px] text-text-secondary leading-relaxed">Provides the reactive frontend layout, type-safe data-flow stores, and custom client dashboard interfaces.</p>
        </div>
        <div className="p-4 bg-surface-3 border border-border rounded-2xl space-y-1">
          <h5 className="font-bold text-text-primary text-xs">Vite Bundler</h5>
          <p className="text-[11px] text-text-secondary leading-relaxed">Allows lightning-fast Hot Module Replacement and production-grade client code bundling optimizations.</p>
        </div>
        <div className="p-4 bg-surface-3 border border-border rounded-2xl space-y-1">
          <h5 className="font-bold text-text-primary text-xs">Lucide Icons</h5>
          <p className="text-[11px] text-text-secondary leading-relaxed">Provides the beautiful, clean, and highly customizable icon sets rendered throughout the workspace.</p>
        </div>
        <div className="p-4 bg-surface-3 border border-border rounded-2xl space-y-1">
          <h5 className="font-bold text-text-primary text-xs">Sequelize & SQLite</h5>
          <p className="text-[11px] text-text-secondary leading-relaxed">Drives the persistent local configuration store, connection managers, and local encryption vaults.</p>
        </div>
        <div className="p-4 bg-surface-3 border border-border rounded-2xl space-y-1">
          <h5 className="font-bold text-text-primary text-xs">Suppaftp & Russh</h5>
          <p className="text-[11px] text-text-secondary leading-relaxed">Provides underlying native Rust transfer layers for FTP, SFTP, and secure connection pools.</p>
        </div>
      </div>

      <div className="p-4 bg-surface-3 border border-border rounded-2xl text-center">
        <p className="text-[11px] text-text-secondary italic">
          Special thanks to the global open-source community for making modern software engineering possible!
        </p>
      </div>
    </div>
  );
}
