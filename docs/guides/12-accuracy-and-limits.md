# Accuracy and limits

Measured on 19 December 2026 with Chromium and VoiceOver. Measure again after larger changes.

## Faults found

| Set | Axe-core alone | With this project |
| --- | --- | --- |
| W3C ACT cases, first run, not used for tuning | 114 of 209 | 141 of 209 |
| UK government tool audit, first run | 27 of 65 | 44 of 65 |
| UK government tool audit, after adding rules for it | 27 of 65 | 58 of 65 |

Expect about two thirds of the faults on a new page. The last row shows that the added rules work. It is not a measure for unknown pages.

## Speech compared with people

Measured on 20 December 2026 (the accuracy run on pull request #12), and for WebKit on 22 December 2026, with the [accuracy run](../11-accuracy-and-ai.md) on GitHub's runners, against final W3C ARIA-AT results for every Tab and Shift+Tab scenario. As in ARIA-AT's own scores, only must and should assertions count.

| Measure | NVDA and Chrome, 91 scenarios | VoiceOver and Chromium, 83 scenarios | VoiceOver and Safari on macOS 26, 83 scenarios | VoiceOver and Playwright WebKit on macOS 26, 83 scenarios |
| --- | --- | --- | --- | --- |
| Words of the human output also captured | 100% | 94.5% | 97.3% | 97.3% |
| Phrase checks that agree with the person, on their own output | 100% of 315 | 98.6% of 281 | 98.6% of 281 | 98.6% of 281 |
| Phrase checks that agree with the person, on the automated capture | 100% of 315 | 96.8% of 281 | 98.9% of 281 | 98.9% of 281 |
| Free AI judge (Ollama qwen2.5:7b) agreeing with the person, where the phrase checks also judged | 98.7% of 308 | 93.6% of 251 | 93.5% of 277 | not measured |

VoiceOver audits therefore run in WebKit, with Option+Tab for Tab (see [setup](../01-setup.md#macos-voiceover)).

What is left:

- **People's verdicts that contradict their own recorded output**: 3 VoiceOver assertions. For example, the person recorded "Regular crust radio button, 1 of 3" and marked "Regular crust" as not conveyed.
- **Chromium differences**: in Chromium, VoiceOver leaves out group names such as "Sandwich Condiments" and says "collapsed" on menu buttons, which it does not in Safari. The Safari and WebKit runs have none of these.
- **Safari key handling, fixed**: Safari scored 95.0% in every run where its "Press Tab to highlight each item" setting took effect, and 98.9% in every run where it did not and Option+Tab was pressed instead (19 runs in December 2026). With the setting on, Tab skipped links inside an open disclosure menu, Shift+Tab from the first radio button moved to the next one, and VoiceOver left the first link out of a tab panel. The accuracy run now turns the setting off and presses Option+Tab, and scored 98.9% in all 6 full runs since.
- **VoiceOver phrases spoken quickly**: VoiceOver's last phrase never showed a short phrase such as "Entering … table", even when read every 40 ms from one long-running AppleScript, so faster sampling was tried and left out.
- **A missed key**: once in about 20 NVDA runs, a scenario heard nothing at all. A scenario, or a Tab step in a journey, that hears nothing, or only VoiceOver's usage hint, now tries once more: a scenario on a fresh page, a Tab step from where it started, and a journey's first Tab by moving focus off the control and back. A step that presses another key, such as Space on a checkbox, and keeps focus on the same control, also moves focus off the control and back, so the reader announces its new state once more; the key is never pressed twice, which would undo it. A key that moves focus elsewhere is not retried. In the listening passes (Tab stops and presses), VoiceOver's usage hint is dropped from what was heard, so a hint alone counts as silence rather than as speech that left the state out.

## Checks on what the reader said at each stop

Measured on 22 December 2026 in the accuracy run, with the checks that page audits now run at every Tab stop (`sr-name-not-heard`, `sr-label-not-heard`, `sr-state-not-heard`, `sr-role-in-name`, `sr-said-twice`, `sr-developer-text`). They ran on every ARIA-AT Tab and Shift+Tab scenario, with the name, role, and states the person confirmed as the facts, once on the person's recorded output and once on the automated capture. ARIA-AT's examples are built to be correct, so every finding is a false alarm.

| | NVDA and Chrome, 91 scenarios | VoiceOver and Safari, 83 scenarios | VoiceOver and Playwright WebKit, 83 scenarios |
| --- | --- | --- | --- |
| Findings on the person's own output | 0 | 2 | 2 |
| Findings on the automated capture | 0 | 1 | 1 |

All three VoiceOver findings are in one plan, the roving radio group, where the person confirmed a name that their own recording does not hold: they marked "Thin crust" as conveyed beside the recording "Regular crust radio button, 1 of 3", and "Navigate backwards from here" beside "Navigate forwards from here". These are the disputed assertions in the list above.

On the planted faults in `fixtures/heard.html` (`test/verify-heard.ts --native`), NVDA on Windows and VoiceOver on macOS 15 each found all five, with nothing else, and nothing on the fixed page. Both also confirmed that a message outside a live region was silent and that the same message in a status region was announced, which is how `auto` decides the scan's guesses.

## Correct results

- In a check with real speech on 17 websites, 24 of 31 reported failures were clearly audible. In 5 others the visible text was still spoken, so they mainly affect voice control. In 2, VoiceOver said something useful although the label was missing.
- The custom rules wrongly failed none of 418 correct W3C cases after fixes. The first run wrongly failed 3.
- About 6 in 10 of the "needs review" and best practice items checked by ear were useful. That was a judgment by one reviewer.

These figures are from before the keyboard pass was added.

## Lessons

- Test on pages that were not used to write the rule. Each new site exposed mistakes that the fixtures hid.
- Content in a scrolling panel is visible to people even when it is below the window.
- Pages render after the load event. Wait until the page is quiet.
- React keeps click handlers in its own properties, not on the element.
- Pressing a cookie button moves focus. Reload before a keyboard check.
- A missing capture is not a fault of the website.
- Silence from the tool is not a pass.

## What needs a person

Whether text matches its image, whether names, headings, and titles are descriptive, whether a different reading order changes the meaning, captions and transcripts, color as the only cue, zoom and reflow, timing, and gestures. NVDA reads whole pages on Windows but gives no positions, so its items are placed on the page by their words; text that appears more than once stays unplaced, so check those layouts with VoiceOver or by hand.

## The AI judge

The free AI judge is a second opinion and never decides a result. With the instructions that let it say "cannot tell from speech", Ollama's qwen2.5:7b first agreed with the people who recorded ARIA-AT results on 94% of the 279 VoiceOver assertions that the phrase checks also judged, up from 86% before. In the run of 20 December 2026 it agreed on 98.7% (NVDA), 93.6% (VoiceOver, Chromium) and 93.5% (VoiceOver, Safari) of the assertions the phrase checks also judged, and on 96.7%, 89.1% and 88.8% of every assertion it judged. The phrase checks score 100%, 96.8% and 98.9% on the same scenarios, so the scripted checks stay in charge.
