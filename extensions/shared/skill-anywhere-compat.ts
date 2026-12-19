import { Editor } from "@earendil-works/pi-tui";

type CompatibleEditorPrototype = {
  __skillAnywherePatched?: boolean;
  setAutocompleteTriggerCharacters: (chars: string[]) => void;
  autocompleteTriggerCharacters: string[];
  autocompleteTriggerPattern: RegExp;
};

const isFunction = (value: unknown): value is (...args: never[]) => void => typeof value === "function";

/** Add `/` to Pi's private editor trigger list until the public API handles mid-line triggers. */
export function installMidLineSlashTrigger(): void {
  // The trigger fields are private on the Editor type but exist at runtime; cast
  // through an `unknown` binding so we never chain `as unknown as` assertions.
  const prototypeSource: unknown = Editor.prototype;
  const prototype = prototypeSource as CompatibleEditorPrototype;
  if (prototype.__skillAnywherePatched) return;

  // The wrapper invokes this private method with the active editor receiver.
  const setTriggers = prototype.setAutocompleteTriggerCharacters;
  if (!isFunction(setTriggers)) {
    throw new Error("The installed Pi TUI does not support the skill-anywhere editor compatibility patch.");
  }

  prototype.__skillAnywherePatched = true;
  const escapeCharClass = (value: string) => value.replace(/[\\^$.*+?()[\]{}|-]/g, "\\$&");
  prototype.setAutocompleteTriggerCharacters = function (this: CompatibleEditorPrototype, chars: string[]): void {
    setTriggers.call(this, chars);
    if (!this.autocompleteTriggerCharacters.includes("/")) this.autocompleteTriggerCharacters.push("/");
    const characters = this.autocompleteTriggerCharacters.map(escapeCharClass).join("");
    this.autocompleteTriggerPattern = new RegExp(`(?:^|[\\s])[${characters}][^\\s]*$`);
  };
}
