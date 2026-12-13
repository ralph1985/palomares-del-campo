import { choice, list, nonempty, record, unique } from './validation.ts';

export interface EditorialChange {
  fieldId: string;
  expectedValue: string;
  newValue: string;
}
export interface EditorialDecision {
  action: 'clarify' | 'blocked' | 'ready';
  message: string;
  changes: EditorialChange[];
}
function exactKeys(object: Record<string, unknown>, keys: string[]): void {
  if (
    Object.keys(object).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(object, key))
  ) {
    throw new Error('Unexpected editorial decision keys.');
  }
}

export function parseEditorialDecision(input: unknown): EditorialDecision {
  const object = record(input);
  exactKeys(object, ['action', 'message', 'changes']);
  const action = choice(object.action, ['clarify', 'blocked', 'ready']);
  const message = nonempty(object.message);
  if (message.length > 2000) throw new Error('Editorial message too long.');
  const changes = list(object.changes, (input) => {
    const change = record(input);
    exactKeys(change, ['fieldId', 'expectedValue', 'newValue']);
    return {
      fieldId: nonempty(change.fieldId),
      expectedValue: nonempty(change.expectedValue),
      newValue: nonempty(change.newValue),
    };
  });
  unique(changes.map((change) => change.fieldId));
  if (changes.length > 12 || (action === 'ready' ? changes.length === 0 : changes.length !== 0)) {
    throw new Error('Invalid editorial decision changes.');
  }
  return { action, message, changes };
}
