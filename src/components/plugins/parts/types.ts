/** What render() may give beside its HTML, for the kit's parts (parts/*.ts). */
export interface PanelData {
  /** <fp-tree data-tree="id"> */
  trees?: Record<string, unknown>;
  /** <fp-chart data-chart="id"> */
  charts?: Record<string, unknown>;
  /** <fp-list data-list="id"> */
  lists?: Record<string, unknown>;
  /** <fp-json data-json="id"> */
  json?: Record<string, unknown>;
  /** <fp-log data-log="id"> */
  logs?: Record<string, unknown>;
}

/** Files given to a panel by dropping them on an <fp-drop>. */
export interface DroppedFile {
  name: string;
  size: number;
  /** Where the plugin can read it: a copy on this computer, or the file in the file pane. */
  path: string;
  /** null: this computer; else the open connection of the file pane it came from. */
  connection: string | null;
}

export interface PartsHost {
  root: ShadowRoot;
  /** The element the shadow root is on: dialogs cover it. */
  host: HTMLElement;
  data: PanelData;
  /** What each part keeps between redraws (what is open, scrolled, chosen), by part. */
  keep: Map<string, any>;
  /** Run an action of the plugin, with more values. */
  act: (action: string, extra?: Record<string, unknown>, target?: HTMLElement) => void;
  /** Put text on the clipboard (and say so). */
  copy: (text: string) => void;
  /** A part drew new <i data-icon> elements after the panel was drawn: FilePilot draws those icons. */
  iconsChanged: () => void;
  /** Files dropped on an <fp-drop>: staged or taken from the file pane, then its action runs. */
  drop?: (el: HTMLElement, e: DragEvent | null) => void;
}

/** Each part: enhances its elements in the panel; returns what to undo when the panel is drawn again. */
export type Part = (host: PartsHost) => void | (() => void);
