if (typeof (globalThis as any).window === "undefined") (globalThis as any).window = globalThis;
export const calls: any[] = [];
export let handler: (req: any) => any = () => ({ status: 200, text: "{}" });
export function setHandler(h: (req: any) => any) { handler = h; }
export async function requestUrl(req: any) {
  calls.push(req);
  const r = await handler(req);
  if (r instanceof Error) throw r;
  return r;
}
export class Notice { constructor(public msg: string) {} }
export class Modal { app: any; contentEl: any; constructor(app: any) { this.app = app; } open() {} close() {} }
