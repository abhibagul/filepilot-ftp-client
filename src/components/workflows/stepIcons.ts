/** Icons steps may name (catalog.ts, plugins' steps); also used for plugin icons. Nothing else imported, so the plugin kit can use it on its own. */
import {
  BellRing, Box, Braces, Copy, FileArchive, FileText, FolderInput, FolderPlus, GitBranch, Globe, History, Link, Lock, LockOpen, MessageCircleQuestion, MessageSquare, OctagonX, PackageOpen, PencilLine, Puzzle, RefreshCcw, Repeat, ScrollText, Send, ShieldCheck, SquareTerminal, Timer, Trash2, Webhook, Workflow as WorkflowIcon,
  Image as ImageIcon,
  type LucideIcon,
} from 'lucide-react';

export const STEP_ICONS: Record<string, LucideIcon> = {
  BellRing, Box, Braces, Copy, FileArchive, FileText, FolderInput, FolderPlus, GitBranch, Globe, History, Link, Lock, LockOpen, MessageCircleQuestion, MessageSquare, OctagonX, PackageOpen, PencilLine, Puzzle, RefreshCcw, Repeat, ScrollText, Send, ShieldCheck, SquareTerminal, Timer, Trash2, Webhook, Workflow: WorkflowIcon, Image: ImageIcon,
};
