# Dialogs and focus

Checkpoints 2.4.3.a, 4.1.2.b, 1.3.2.a, and 2.1.1.a.

A dialog is modal when the page behind it cannot be used, usually because it is dimmed. Tooltips, popovers, and menus are not modal, so focus does not have to stay in them.

The auditor holds a dialog to the modal rules when it is opened with `showModal()`, has `aria-modal="true"` or `role="alertdialog"`, or a backdrop covers the page. A `role="dialog"` window with none of these, such as a video player's transcript window, is not modal. Neither is a panel opened by a button with `aria-expanded`, such as a shopping bag menu, even when the page dims behind it.

A link with a real address that opens a dialog in place, instead of going to that address, acts as a button. With `--interact`, the auditor flags it for review (`sr-link-as-button`), because a screen reader announces it as a link.

## Test every modal dialog

1. Open it with Enter or Space. Focus moves into it.
2. Press Tab and Shift+Tab through all of it. Focus never reaches the dimmed page.
3. Press Escape with focus on each kind of control inside, including dropdowns and editors. The dialog closes.
4. Focus is back on the control that opened it. Repeat with the close button, Cancel, and Save.
5. With a screen reader, the dialog's name and the word "dialog" are announced.
6. Read with the virtual cursor. It stays inside the dialog.

## Test every action

1. Filter, sort, change page, save, or delete.
2. Check `document.activeElement`. It is a control near the change, not `body`.
3. If the control you used disappears, focus moves to the next logical control.
4. If the page expands in place, as with View more, focus may stay on the button or move to the new content. Both are fine.

## Where should focus start?

| Case | ARIA practices |
| --- | --- |
| Normal dialog | First focusable element, often the close button |
| Destructive confirmation | The least destructive button, such as Cancel |
| Long text | The heading may take focus |
| Dropdown | The selected option |

WCAG only requires that focus moves into the dialog in a logical order. Report another starting point as a best practice, not as a failure. Focus that stays behind the dialog always fails.

A ⋮ menu that appears on hover must still get focus back when its menu closes.

## Fix

```html
<button id="open">Settings</button>
<dialog id="settings" aria-labelledby="settings-title">
  <h2 id="settings-title">Settings</h2>
  <button>Close</button>
</dialog>
<script>document.querySelector("#open").onclick = () => document.querySelector("#settings").showModal();</script>
```

`showModal()` moves focus in, keeps it there, closes on Escape, and returns focus. For a custom dialog, add `role="dialog"`, `aria-modal="true"`, a name, an inert background, and the focus handling.

## What real speech showed

On a demo page in three rounds, VoiceOver said nothing when a dialog without a role or focus opened. On the corrected page it said "Accessibility Issues dialogue" each time.

## What the tool does

`npm run discover -- --interact` opens dialogs and checks role, focus, containment, Escape, and focus return. It never presses controls whose names suggest a lasting effect, and it does not run in signed-in sessions. Test those dialogs by hand.
