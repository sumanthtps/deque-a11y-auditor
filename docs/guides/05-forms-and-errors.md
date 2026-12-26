# Forms and errors

Checkpoints 3.3.1.b, 3.3.2.a to 3.3.2.c, 3.3.3.a, 3.3.4.a, 1.3.1.d, 3.2.2.a, and 4.1.3.a.

## Labels and hints

1. Every field has a visible label, or an icon whose meaning is clear and that has an accessible name.
2. The label stays visible while you type.
3. Formats, limits, and consequences are explained in text. Connect hints with `aria-describedby`. The connection is a best practice, but the explanation is required when people need it.
4. Radio buttons and checkboxes that are unclear alone have a group name, through `fieldset` and `legend` or `role="radiogroup"` with a label.
5. Changing a value does not close a dialog, submit, or navigate without warning.

A placeholder as the only label is a common failure, because it disappears when you type.

The auditor treats radio buttons with one name as a set, and also check boxes whose names share a start, such as `major_cs` and `major_eng`, or `topics[]`. A set with no named group is flagged for review (`sr-ungrouped-options`).

## Required fields

At least one must be true for each required field: the label shows it, instructions at the top say it, or an error names the field that was skipped. An asterisk alone passes at the minimum level. Explain it, and set `required`.

A form with several fields fails if nothing marks the required ones and the submit button stays disabled, because no error can ever appear.

## Errors

1. Submit the empty form. Then submit wrong formats.
2. Each error is in text. A red border alone fails.
3. The text names the field and the problem.
4. If a correction is known, the message suggests it. Login errors are exempt for security.
5. The screen reader announces it, through a live region or because focus moves to the field.
6. Actions with legal or financial effect, deletions, and test submissions can be reversed, checked, or confirmed.

Linking the message with `aria-describedby` and setting `aria-invalid="true"` are best practices. The failure is an error that is not identified in text.

## Fix

```html
<label for="email">Work email (required)</label>
<p id="email-hint">Use your company address.</p>
<p id="email-error" role="alert"></p>
<input id="email" type="email" autocomplete="email" required aria-describedby="email-hint email-error">
```

When validation fails, write "Work email is required" into `email-error`, set `aria-invalid="true"`, and move focus to the first wrong field.

## What real speech showed

On a demo page, an error inserted without a live region was silent in three rounds. On the corrected page VoiceOver said "ERROR: Name is required."

## What the tool does

`npm run discover` checks names, groups, hints, required states, and visible error summaries. `--interact --submit-empty-forms` submits each form empty on a site you may test. Requests other than GET are blocked, so nothing is sent. Test wrong formats, suggestions, and confirmations by hand.
