/**
 * The icons plugins may name (manifest "icon", panels, steps, <i data-icon>), with nothing else imported, so
 * the plugin kit (its gallery, the starter's previews) can draw them on its own.
 */
import {
  Puzzle, ShieldCheck, Globe, FileText, FileOutput, SquareTerminal, LayoutPanelLeft,
  Activity, Archive, BarChart3, Bell, Bookmark, Bot, Box, Bug, Calendar, Cloud, Code2, Cpu, Database, FileCode, Folder,
  GitBranch, Image, KeyRound, Link, List, Lock, Mail, Map as MapIcon, MessageSquare, Monitor, Package, Rocket, Search,
  Server, Settings, Shield, Star, Table, Tag, Terminal, Timer, Upload, Users, Wrench, Zap,
  CircleCheck, CircleX, CircleAlert, TriangleAlert, Info, RefreshCw, Play, Pause, Download, ExternalLink, Clock,
  HardDrive, Plus, Minus, X, Check, ChevronRight, ChevronLeft, ChevronDown, ChevronUp, Eye, EyeOff, Pencil, Sparkles, Gauge, Flame, Images, Scissors,
  Inbox, Hash, CloudOff, Plug, Unplug, Megaphone, Palette, Layers, ListChecks, Settings2, ShieldAlert, Key,
  LogIn, LogOut, Undo2, Save, Filter, ArrowRight, ArrowUpRight, Mailbox, Webhook, Wifi, WifiOff, Power, Ban, Scaling, Ruler, Shrink, FileImage,
  AppWindow, GitCompareArrows, FileDiff, FolderOpen, Columns2, FolderGit2, ScreenShare, Waypoints, Globe2, Fingerprint, EyeOff as Hidden,
  GitCommitHorizontal, GitPullRequest, GitMerge, GitFork, History, CloudUpload,
  Container, Square, PowerOff, PanelRight, Replace,
  Copy, ChevronsLeft, ChevronsRight, Trash2, Ellipsis, EllipsisVertical, Braces, Eraser, Binary, PencilLine, ListTree, SlidersHorizontal,
  Send, GripVertical, FolderTree, ScrollText, ChartLine, ChartBar, ChartPie, MemoryStick, Network, CircleDot,
  type LucideIcon,
} from 'lucide-react';
import { STEP_ICONS } from '../workflows/stepIcons';

/** Icons plugins may name (manifest "icon", panels, steps). Others show a default icon. */
export const PANEL_ICONS: Record<string, LucideIcon> = {
  ...STEP_ICONS,
  Activity, Archive, BarChart3, Bell, Bookmark, Bot, Box, Bug, Calendar, Cloud, Code2, Cpu, Database, FileCode, FileText,
  Folder, GitBranch, Globe, Image, KeyRound, LayoutPanelLeft, Link, List, Lock, Mail, Map: MapIcon, MessageSquare, Monitor,
  Package, Puzzle, Rocket, Search, Server, Settings, Shield, ShieldCheck, Star, Table, Tag, Terminal, Timer, Upload, Users,
  Wrench, Zap,
  // For panels: states and actions.
  CircleCheck, CircleX, CircleAlert, TriangleAlert, Info, RefreshCw, Play, Pause, Download, ExternalLink, Clock,
  HardDrive, Plus, Minus, X, Check, ChevronRight, ChevronLeft, ChevronDown, ChevronUp, Eye, EyeOff, Pencil, Sparkles, Gauge, Flame, Images, Scissors,
  Inbox, Hash, CloudOff, Plug, Unplug, Megaphone, Palette, Layers, ListChecks, Settings2, ShieldAlert, Key,
  LogIn, LogOut, Undo2, Save, Filter, ArrowRight, ArrowUpRight, Mailbox, Webhook, Wifi, WifiOff, Power, Ban, Scaling, Ruler, Shrink, FileImage,
  // For commands that open programs.
  AppWindow, GitCompareArrows, FileDiff, FolderOpen, Columns2, FolderGit2, ScreenShare, SquareTerminal,
  // For routes (Tor).
  Waypoints, Globe2, Fingerprint, Hidden,
  // For Git.
  GitCommitHorizontal, GitPullRequest, GitMerge, GitFork, History, CloudUpload,
  // For databases and containers.
  Container, Square, PowerOff, PanelRight, Replace, FileOutput,
  // For the kit's parts (menus, pagers, chips, copy buttons) and panels in general.
  Copy, ChevronsLeft, ChevronsRight, Trash2, Ellipsis, EllipsisVertical, Braces, Eraser, Binary, PencilLine, ListTree, SlidersHorizontal,
  Send, GripVertical, FolderTree, ScrollText, ChartLine, ChartBar, ChartPie, MemoryStick, Network, CircleDot,
};

export const PANEL_ICON_NAMES = Object.keys(PANEL_ICONS);
