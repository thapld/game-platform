import {
  MAX_ERROR_EVENTS_PER_MINUTE, MAX_ERROR_MESSAGE_LENGTH, MAX_ERROR_SOURCE_LENGTH, MAX_ERROR_STACK_LENGTH, type GameErrorReport,
} from '@gp/protocol';

type CapturedEvent = Event & { message?: unknown; filename?: unknown; lineno?: unknown; colno?: unknown; error?: unknown; reason?: unknown };

function position(value: unknown) {
  return Number.isInteger(value) && (value as number) >= 0 ? value as number : undefined;
}

function text(value: unknown) {
  if (value && typeof value === 'object' && 'message' in value && typeof value.message === 'string') return value.message;
  try {
    return String(value);
  } catch {
    return 'Unknown error';
  }
}

export function describeError(event: CapturedEvent): GameErrorReport {
  const kind = event.type === 'unhandledrejection' ? 'unhandledrejection' : 'error';
  const cause = kind === 'error' ? event.error : event.reason;
  const message = kind === 'error' && typeof event.message === 'string' && event.message ? event.message : text(cause);
  const stack = cause && typeof cause === 'object' && 'stack' in cause && typeof cause.stack === 'string' ? cause.stack : undefined;
  const source = typeof event.filename === 'string' && event.filename ? event.filename : undefined;
  const line = position(event.lineno);
  const col = position(event.colno);
  return {
    kind,
    message: message.slice(0, MAX_ERROR_MESSAGE_LENGTH),
    ...(source !== undefined && { source: source.slice(0, MAX_ERROR_SOURCE_LENGTH) }),
    ...(line !== undefined && { line }),
    ...(col !== undefined && { col }),
    ...(stack !== undefined && { stack: stack.slice(0, MAX_ERROR_STACK_LENGTH) }),
  };
}

/** Reports uncaught errors and unhandled rejections, at most 10 per rolling minute. */
export function installErrorCapture(
  host: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>,
  send: (report: GameErrorReport) => void,
  now: () => number = Date.now,
) {
  const sent: number[] = [];
  function capture(event: Event) {
    const time = now();
    while (sent.length && time - sent[0] >= 60_000) sent.shift();
    if (sent.length >= MAX_ERROR_EVENTS_PER_MINUTE) return;
    sent.push(time);
    send(describeError(event));
  }
  host.addEventListener('error', capture);
  host.addEventListener('unhandledrejection', capture);
  return () => {
    host.removeEventListener('error', capture);
    host.removeEventListener('unhandledrejection', capture);
  };
}
