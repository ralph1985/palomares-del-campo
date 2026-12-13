export const maximumMailBytes = 25 * 1024 * 1024;
export const maximumHeaderBytes = 64 * 1024;

export interface MailboxSnapshot {
  uidValidity: number;
  uidNext: number;
  readOnly: boolean;
}
export interface HeaderSnapshot {
  uid: number;
  size: number;
  headers: Uint8Array;
}
export interface TestInbox {
  open: () => Promise<MailboxSnapshot>;
  headers: (lowerUid: number, upperUid: number) => Promise<HeaderSnapshot[]>;
  source: (uid: number) => Promise<Uint8Array | null>;
  close: () => Promise<void>;
}
