# ime-check

Finds Korean, Japanese and Chinese typing bugs in web apps by typing into a real browser.

```
$ npx ime-check http://localhost:3000

✗ <textarea#t> "Message"
    error ko: In Korean, Enter while the last syllable is still being composed does not act exactly once with the full text.
      typed: 안녕하세요, then pressed Enter while the last syllable was still being composed
      seen in 6 of 6 tries
      Seen with the macOS Chrome key order; not with the Windows Chrome one.
      page text: expected "안녕하세요", got "안녕하세요 요"
      fix: Return early while event.isComposing is true and act on the real Enter that arrives right after it. If you keep your own flag, clear it on compositionend without a timer.
```

This is part of an output. `expected` is what the page shows without composition, `got` is what it shows after typing the way a Korean IME does. The `Seen with` line says which platform's key order produced the difference (see [Key orders](#key-orders)).

People who type these languages compose each character from several keystrokes. An app that handles Enter without knowing this sends half a word, or sends the last syllable twice. Tests written with `fill()` or `type()` never compose, so they pass.

## Use

Needs Node 22 or newer and Chrome, Chromium or Edge. No dependencies. Run it with npx:

```
npx ime-check <url>
npx ime-check <url> --click "#open-chat" --selector textarea
npx ime-check <url> --json
```

`--click` opens the part of the page that has the field, `--selector` limits the check to matching fields, `--json` prints everything as JSON. `--help` lists the rest.

Exit code for CI: `0` no problems (warnings alone still count as `0`), `1` problems found, `2` could not check. If no field could be checked, `ok` is `false` and the code is `2`. The summary line counts skipped fields and fields of types it does not check (`email`, `url`, `password`, `number`, dates), and the output names them. A pass says nothing about those. A page or server that gives no answer for 30 seconds is reported as "could not check".

**On a local dev server, Enter really sends.** The tool types into each field and presses Enter several times (dozens of times in a broken field), so test messages end up in your development database. Use a throwaway database, or pass `allowWrites: false` from code to block those requests too.

On the author's PC one field on an ordinary page took 7 to 10 seconds, start of Chrome included (5 test pages, Chrome on Windows 11). A page that saves drafts to the server took 14, a page that keeps a long-polling request open 13, a page with an image that never finishes 19, because the first visit waits 10 seconds for it. Fields are checked one after another (16 seconds for three fields, two of them broken). A busy machine takes longer.

To call it from code, install it with `npm i -D ime-check`:

```js
import { check } from 'ime-check';
const { ok, fields, checked, skipped } = await check('http://localhost:3000');
```

## What it checks

| Check | Bug |
|---|---|
| `ko` | Enter during composition sends twice, sends without the last syllable, or is swallowed |
| `ja` | The Enter that only confirms a word also sends |
| `typing` | The page rewrites the field while a syllable is being composed, which breaks it apart |
| `filter` | "Digits only" or "three letters at most" stops one key per letter but lets composed text in |
| `stale` | A counter, preview or result list never catches up with the last syllable |
| `split` | Comma or space that makes a tag leaves the last syllable behind |
| `leave` | Tab loses or repeats the last syllable |
| `jaTab` | Tab that only picks a suggestion of the IME (Japanese) also acts. Only looked at when `leave` is clean. A warning if only the macOS Chrome order differs |
| `escape` | Escape that only cancels a conversion closes the dialog |
| `arrow` | An arrow key meant for the IME moves a list or recalls history |
| `erase` | Backspace on a half-typed syllable also deletes a tag |
| `safari` | Same as `ja`, in the event order of Safari before WebKit fixed it in April 2026. Reported as a warning. `--strict` makes warnings errors |

There are no rules about your code. Each field is used in two ways that should end the same, for example confirming a word with Enter and without it. What is compared: the field, the other fields, which one has focus, which buttons are enabled, what is checked or selected, the text on the page, the address, new windows and write requests. If anything ends up different, both ways are repeated. The way without composition must end the same every time, otherwise nothing is claimed. It is reported as a problem if the other way was different on all six tries. If it was different on about half of them or more, both go on to ten tries, and six different ones are enough. The output says how often it was seen. Anything less is a note that names what differed and how often, because a bug that comes and goes looks like that. Where a page changes by itself or from visit to visit (clocks, timestamps, a random tip, a random reply), only those parts are left out, the rest of the page is still compared, and the output says so. "No change seen after Enter" means none of the things above changed, not that Enter does nothing.

### Key orders

A key pressed during composition reaches the page as a keydown with `keyCode` 229, but its `key` depends on the platform. `ja`, `ko`, `split`, `leave`, `jaTab` and `escape` are sent in two shapes, and a difference under either one is a problem:

- `mac-chrome`: `key` is the real key name (`Enter`, `Escape`, `,`). A comma or space arrives together with the last syllable as one piece of text, with no separate key after it.
- `windows-chrome`: `key` is `Process`. In Korean the real key follows as a second keydown after the composition has ended.

Every problem and warning says where it was seen. In the text output it is the `Seen with` line. In `--json` each failed result has `platforms` (the shapes that differed) and, when a shape was sent and ended the same, `notSeenOn`. A handler that only looks at `event.key` usually fails with `mac-chrome` alone, because `Process` never matches it. Other values of `platforms`: `old-safari` for the `safari` check, and `any` for `typing`, `filter` and `stale`, where composing alone is enough and no such key is involved. `arrow` and `erase` are only sent in the `mac-chrome` shape.

The Escape of the `escape` check cancels the composition: the last syllable is dropped and no text is inserted.

POST, PUT, PATCH, DELETE and beacons are blocked unless both the page and the server they go to are local. This also covers new windows, popups, iframes and workers, which are held until blocking is on. New windows are closed after each try. GET requests are not blocked, so a form or link that changes something with GET still does. WebSocket and WebRTC messages are not blocked either. Use `--allow-writes` to turn blocking off.

## How good is it

Measured on local pages with a known answer (2026-12-25, Chrome on Windows 11). The pages come with the source code of this tool, not with the installed package. In a copy of the source, `npm run bench` repeats the first row and `npm run bench -- unseen` the second, and so on.

| Set | First version | Now |
|---|---|---|
| `bench`, 60 pages (29 broken, 30 correct, 1 that freezes), used while improving the tool | on the first 48 pages: 35 and 36 right in two runs, 11 bugs missed, 1 to 2 false alarms | 60 right |
| `unseen`, 19 pages (10 broken, 9 correct), written after that | 10 right | **15 right on the first run**, 19 after fixing what it showed. 18 now: one bug (Tab in the middle of a word, macOS key order only) was later lowered to a warning |
| `unseen2`, 10 pages (5 broken, 5 correct), written after that | 9 right | **10 right on the first run** |
| `unseen3`, 10 pages (5 broken, 5 correct), written after that | not run | **9 right on the first run** (one false alarm). The second run gave a false alarm on another page, depending on timing. 10 after fixing both |
| `review`, 48 pages (26 broken, 22 correct), written by a second reviewer, except 3. Used while fixing what the review found | not run. The version before these fixes: 38 of 45 right, 4 bugs missed, 2 false alarms, 1 page not checked | 47 right: one false alarm on `server-draft-ok`, a page that keeps a draft on the server. That page alone: 2 false alarms in 33 runs. The correct pages five times each: 0 false alarms in 110 runs |
| `unseen4`, 18 pages (7 broken, 11 correct), written after that. Random greetings, tips and replies, one-time codes, server drafts | not run | **18 right on the first run**. A later change made `todo-ok` a false alarm every time, because it gives each row a random id. Fixed: 18 right again, and 0 false alarms in 12 more runs of that page |
| `typeahead`, 10 pages (5 broken, 5 correct). Search fields with suggestions from a server, some of which swap the field for a new one after it gets the cursor. Used while fixing that | the version before the fix: 15 right of 20 in two runs, 4 bugs missed, 1 false alarm | 30 right of 30 in three runs |

Re-run on 2026-12-26 after that last fix, once each: `bench` 60 of 60, `unseen2` 10 of 10, `unseen3` 10 of 10, `unseen4` 18 of 18. Measured on earlier versions, correct pages five times each: 0 false alarms in 110 runs of `review`, 55 of `unseen4` and 150 of `bench`.

These are small sets, and except for `review` the same author wrote the pages, the answers and the tool. They do not say how it does on real sites. The first-run scores are what the author noted at the time. This repository starts with the fixed tool, so you cannot check them in its history. In the source code each answer has a one-line reason, and most of the broken pages in `bench` a link to a real issue.

The broken pages in `bench` are not 29 different bugs. Many are the same mistake in another place:

| Mistake | Pages |
|---|---|
| Enter is not guarded, so the last syllable is sent again | 11 (8 of the first 23) |
| Enter that only confirms a word acts | 4 |
| Text on the page misses the last syllable | 3 |
| The field is rewritten while composing | 3 |
| A limit or filter only stops key presses | 2 |
| Arrow key acts while composing | 2 |
| Enter swallowed, comma, Tab, Escape | 1 each |

## Tried on

Element Plus input tag had this bug, reported by a Korean user in [March 2026](https://github.com/element-plus/element-plus/issues/23788). The first version of `ime-check` failed on 2.13.3 and passed on 2.14.10. Not run again since then.

## Limits

- Composition and key presses are simulated through the Chrome DevTools protocol. It is not a real operating system keyboard. The key order for macOS was read from Chromium's source, not recorded from a Mac. The one for Windows comes from recordings of the Korean IME: one published for Escape, and one person typing Enter and Tab once each in Chrome on Windows 11. Comma and space are assumed to arrive the same way. The macOS order was not confirmed on a real keyboard. In both shapes the keydown of each letter is sent with `key` `Process`.
- It never runs Safari or Firefox. The `safari` check only replays the event order.
- Only text fields visible on load, or after `--click`. Same-origin iframes and open shadow roots are included. Cross-origin iframes and closed shadow roots are not.
- Pages that need a sign-in are not supported yet.
- Only keys are tried. Sending by clicking a button with the mouse is not tried, so a bug that shows only on that click is not seen. It does see a button that stays disabled.
- What the server remembers leaks into the results. Cookies and browser storage are emptied for each try, the server is not, and up to six windows are open at once. If the page loads a draft or messages saved by another try, those parts differ from visit to visit and are left out, so bugs there can be missed. It can also cause a false alarm (2 in 33 runs of our test page). Use a server you can reset, or block writes.
- A page that picks one of two texts at random after Enter can still look like a bug by chance. Calculated chance per checked field: 0.2% with two texts, 0.1% with three, 0.03% with four. If the random text already appears while typing, more comparisons see it: 0.9%, 0.3%, 0.2%. Several random spots on one page add up. Measured: 0 false alarms in 40 runs each of a page with two replies, one with three replies and one with two hints while typing (measured on an earlier version). That is too few runs to confirm the calculated numbers.
- Ctrl+Enter, Cmd+Enter and separators other than comma and space are not tried.
- Some pages load their search tool when the field gets the cursor, and swap the field for a new one. On those pages typing starts after the swap. What happens to someone who types while the field is being swapped (letters can double) is not checked.
- A field that only reacts when its text matches something, such as a search list, needs `--text` with a matching word.
- A bug that leaves no trace in the page, the address, a new window or a write request is not seen.
- A bug that shows on fewer than about six of ten tries is only a note, not a problem. One that shows even less often can be missed without a note.
- Late reactions: after the last key it waits for timers of up to 1.5 seconds and for open requests, 3.5 seconds at most. What happens later is not seen. If a page has workers, sockets or repeating timers, it watches for 0.8 seconds, so a reaction that comes from one of those later than that is not seen.
- In a part of the page that changes by itself, a wrong number is not seen. Write requests that are also sent while typing (typing notices, autosave) are not counted, so sending one of those twice is not seen.
- Some pages show a log of the keys and input events they receive (editor playgrounds do). Before a difference in the page text or another field is reported, Shift, Control and a letter that is deleted again are pressed without composition. A part of the page that changes from that is left out, so a bug that shows only inside that part is not seen. A log that does not react to those keys, for example one that lists only composition events, still gives a false alarm.

## Reporting a problem

False alarms and missed bugs are both useful. Open an [issue](https://github.com/jwn7/ime-check/issues) with the page (or the smallest HTML that shows it), the command and the output. Issues are read about once a week.
