import { useState, useEffect } from 'react';
import { ChevronRight, ChevronLeft, Folder, Server, Gauge, Eye, AppWindow, Check } from 'lucide-react';

interface Slide {
  title: string;
  description: string;
  icon: React.ReactNode;
}

const SLIDES: Slide[] = [
  {
    title: 'Welcome to FilePilot',
    description: 'A dual-pane file transfer client for SFTP, FTP/FTPS and WebDAV servers, S3-compatible and other cloud object storage (Alibaba OSS, Tencent COS, Huawei OBS, Google Cloud, Azure), and Google Drive, Dropbox and OneDrive.',
    icon: <AppWindow size={36} className="text-brand-400" />,
  },
  {
    title: 'Multi-Tab Sessions',
    description: 'Manage multiple sessions simultaneously. Click the "+" button in the top tab bar to open new independent local/remote explorer views.',
    icon: <Folder size={36} className="text-accent-cyan" />,
  },
  {
    title: 'Drive Switchers & Path Input',
    description: 'Switch Windows drives (C:\\, D:\\, E:\\) instantly or type a path into the path box above either pane and press Enter.',
    icon: <Server size={36} className="text-accent-green" />,
  },
  {
    title: 'In-App Text & Code Editing',
    description: 'Right-click any remote or local file, select "View / Edit File" to launch our code editor, modify text, and click Save to auto-upload.',
    icon: <Eye size={36} className="text-accent-amber" />,
  },
  {
    title: 'Throttling & Speed Limits',
    description: 'Throttle your transfers at will. Use the "Limit" selector in the transfer panel to set global speed caps or pause/resume queued files.',
    icon: <Gauge size={36} className="text-accent-red" />,
  },
];

export function OnboardingModal() {
  const [isOpen, setIsOpen] = useState(false);
  const [currentSlide, setCurrentSlide] = useState(0);

  useEffect(() => {
    const onboarded = localStorage.getItem('filepilot_onboarded');
    if (!onboarded) {
      setIsOpen(true);
    }
  }, []);

  const handleNext = () => {
    if (currentSlide < SLIDES.length - 1) {
      setCurrentSlide(currentSlide + 1);
    } else {
      handleComplete();
    }
  };

  const handleBack = () => {
    if (currentSlide > 0) {
      setCurrentSlide(currentSlide - 1);
    }
  };

  const handleComplete = () => {
    localStorage.setItem('filepilot_onboarded', 'true');
    setIsOpen(false);
  };

  if (!isOpen) return null;

  const slide = SLIDES[currentSlide];

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-md p-4">
      <div className="relative flex flex-col w-full max-w-lg bg-surface-1 border border-border rounded-2xl overflow-hidden shadow-2xl p-6 text-center animate-fade-in">
        {/* Progress dots */}
        <div className="flex justify-center gap-1.5 mb-6">
          {SLIDES.map((_, i) => (
            <div
              key={i}
              className={`h-1 rounded-full transition-all duration-200 ${
                i === currentSlide ? 'w-6 bg-brand-500' : 'w-2 bg-surface-3'
              }`}
            />
          ))}
        </div>

        {/* Feature Icon */}
        <div className="mx-auto p-5 rounded-2xl bg-surface-2 border border-border shadow-inner mb-5">
          {slide.icon}
        </div>

        {/* Title & Desc */}
        <h2 className="text-lg font-bold text-text-primary mb-2 transition-all duration-200">
          {slide.title}
        </h2>
        <p className="text-xs text-text-secondary leading-relaxed max-w-sm mx-auto mb-8 h-12">
          {slide.description}
        </p>

        {/* Footer controls */}
        <div className="flex items-center justify-between mt-auto">
          <button
            onClick={handleBack}
            disabled={currentSlide === 0}
            className="flex items-center gap-1 px-3 py-1.5 bg-surface-2 hover:bg-surface-3 disabled:opacity-30 border border-border text-xs font-semibold text-text-primary rounded-lg transition-all cursor-pointer border-none"
          >
            <ChevronLeft size={14} />
            <span>Back</span>
          </button>

          {currentSlide === SLIDES.length - 1 ? (
            <button
              onClick={handleComplete}
              className="flex items-center gap-1.5 px-4 py-2 bg-brand-600 hover:bg-brand-500 text-white font-bold text-xs rounded-lg shadow-lg hover:shadow-brand-500/20 active:scale-95 transition-all cursor-pointer border-none"
            >
              <span>Get Started</span>
              <Check size={14} />
            </button>
          ) : (
            <button
              onClick={handleNext}
              className="flex items-center gap-1 px-3.5 py-1.5 bg-brand-600 hover:bg-brand-500 text-white font-semibold text-xs rounded-lg shadow-md hover:shadow-brand-500/10 transition-all cursor-pointer border-none"
            >
              <span>Next</span>
              <ChevronRight size={14} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
