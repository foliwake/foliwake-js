// What a transfer tells the person who waits for it (transfer-display.ts shows it).

/** How far something is, in any unit. */
export interface Amount {
  done: number;
  total: number;
}

export type TransferEvent =
  /** The file is read here before it is sent, or again before its pointer is written. */
  | { state: 'reading'; file: string }
  /** Bytes; the first event of an upload that goes on says what the server has already. */
  | ({ state: 'sending' | 'receiving'; file: string } & Amount)
  /**
   * `checking-here`: this computer checks the whole file; `checking`: the server does; `queued`: it is stored and the
   * server checks another one first; `elsewhere`: another caller is uploading the same file.
   */
  | { state: 'checking-here' | 'checking' | 'queued' | 'elsewhere'; file: string; progress?: Amount | undefined };
