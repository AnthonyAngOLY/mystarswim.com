# What Star Swim looks and sounds like

There was no brand document. This is the one that is already being
followed — read off the pages we actually serve, not invented here. It is
a starting point for Anthony to correct and extend, not a decision made
on his behalf.

**Where it came from:** `guide.css`, `parent/index.html`,
`attendance/index.html`, `welcome.html`, `logo.png`, `badges/`, and the
printed passport. Where those disagree, the printed passport wins — see
*The artwork is not ours to redraw* below.

---

## The marks

| File | What it is | Use it for |
|---|---|---|
| `logo.png` | The circular SS monogram: two blues split by a wave, two white stars | Anything. This is the mark. |
| `badges/star-swim-mark.png` | **The same monogram as `logo.png`**, smaller | Where the mark is needed at badge size |
| `badges/ss-*.png` | Stage roundels — Swim Starters A–B, Learn to Swim 1–6 | Showing progression |
| `badges/mas-*.png` | MAS BADGES roundels, Starfish to Dolphin | The other syllabus |
| `badges/ms-*.png` | The three award shields | Milestones, not stages |
| `certs/*.png` | The six stage certificates at 150 dpi | Previews only |

The logo is a circle. Do not put it in a square, do not crop it, do not
re-colour it, and do not set it on a mid-blue background where the top
half disappears.

**THERE IS NO WORDMARK ARTWORK.** This table said `star-swim-mark.png` was
one, and it is not — it is the same circular monogram as `logo.png` at a
smaller size. The error cost real work: a poster was built with both,
which drew the same mark twice side by side, and nobody could see why it
looked wrong until the two files were opened next to each other.

The "StarSwim" lettering exists only as part of the passport artwork
(`STAR_SWIM_PASSPORT_SYLLABUS.pdf` — it is on the certificates and on the
progression chart). It has never been exported on its own. Until it is,
a layout that needs the name next to the mark sets **Star Swim** in type,
or carries the mark alone.

`print/star-swim-wordmark.png` is not it either. That file is the words
"Star Swim" set in a plain bold sans and coloured blue — type somebody
generated, not the passport's lettering. Using it is the same as setting
the name yourself, with the drawback that it cannot be resized, recoloured
or re-kerned.

## The colours

These are the CSS variables already in `guide.css` and both apps. Use the
variable names; they mean something.

| | Hex | What it is for |
|---|---|---|
| `--primary` | `#0EA5E9` | The sky blue. Buttons, links, the one thing on screen you want tapped. |
| `--primary-press` | `#0284C7` | Pressed, and darker blue text on white |
| `--primary-soft` | `#E0F2FE` | A tinted panel behind something blue |
| `--primary-on-soft` | `#0369A1` | Text ON that tinted panel. Not the plain primary — it fails contrast. |
| `--ink` / `--text` | `#0C1E2E` | Body text. Near-black with blue in it, never `#000`. |
| `--muted` | `#5B7488` | Second-line text, captions, anything you are allowed to skip |
| `--bg` | `#EEF7FD` | The page. Pale blue, not white. |
| `--surface` | `#FFFFFF` | Cards sitting on that page |
| `--border` | `#DAEDF8` | 1px, pale blue. Cards are separated by a line, not a shadow. |

And the four meanings, each a background / border / text trio:

| | bg | border | text |
|---|---|---|---|
| good | `#ECFDF5` | `#A7F3D0` | `#059669` |
| warn | `#FFFBEB` | `#FCD34D` | `#B45309` |
| stop | `#FFF1F1` | `#FCA5A5` | `#DC2626` |
| quiet | `#F1F5F9` | `#CBD5E1` | `#475569` |

**Red is for a thing that has gone wrong**, never for emphasis. A red
heading on a flyer reads as a problem.

## The type

The system stack, everywhere:

```
-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto,
"Helvetica Neue", Arial, sans-serif
```

Not a choice to apologise for. It renders instantly, it is already
familiar on the device holding it, and it never arrives late and shifts
the page under somebody's thumb.

Weights: 800 for headings, 700 for anything that must be noticed, 400 for
prose. There is no 600 and no 300 — two weights apart reads as emphasis;
one weight apart reads as a rendering fault.

`fonts/caveat-600-latin.woff2` is the one exception: a script face, used
for the examiner's signature line on a printed certificate and nowhere
else. It is SIL OFL and its licence travels with it.

**Cachet and Panton are licensed and are NOT in this repository.** If a
layout needs them, it is a layout for someone with the licence.

## The shapes

- Corners: 10–12px on a card, 999px on a pill, 50% on the logo.
- A card is `--surface` on `--bg` with a 1px `--border`. Shadows are for
  something floating above the page, which is almost never.
- Roundels are circles with a 3–4px coloured ring in the stage's own
  colour.
- Illustration is flat, friendly and uncluttered — a single creature, a
  big numeral, generous white space. It is drawn for a five-year-old and
  read by their parent.

## How it sounds

**Light, warm, and short.** Say the thing. A sentence a tired parent reads
at 6am standing up, once.

- Second person. "You", "your swimmer". Not "the customer", not "users".
- Plain words. A parent reads **Syllabus**, never "grading programme".
- Humour where it fits, and only where it fits: a joke about a certificate
  at the bottom of a swim bag is good. A joke in an error message is not.
- Never breezy about something that has gone wrong. If a code did not
  arrive, say what to do, in order, and give the phone number.
- No exclamation marks in the apps. One on a flyer is the limit.
- No marketing nouns — "solution", "platform", "seamless", "empower",
  "revolutionise". If a sentence would survive being about insurance, it
  is the wrong sentence.

Good, from pages already shipped:

> Your swimmer, on your phone.

> The first time, we text you a code. You then choose a password, and
> after that it is your number and your password — no waiting for a
> message.

> Nothing to download from a store.

## The company, on anything a customer reads

**STAR SWIM SDN. BHD.** — with the full stops.
137, Jalan Sultan Abdul Jalil, 30000 Ipoh, Perak.
Classes: 012 253 9655 · www.mystarswim.com

That is the **operating** address, and it is the right one here: it is
where they come to swim. The registered address is for registries, LHDN
and banks, and belongs on nothing a parent reads. See CLAUDE.md.

## The artwork is not ours to redraw

Every stage roundel, certificate, sticker and the progression chart live
in **`STAR_SWIM_PASSPORT_SYLLABUS.pdf`**. They are finished and
print-ready. A badge invented in HTML because it was quicker to draw than
to look up is wasted work and wrong. Use the files.

Nothing KuRenang-branded is a reference for anything, ever.

## One thing to fix

`join-character.png` has **Nike swooshes on the shoes** — plainly visible
at print size. It is fine on a screen nobody studies; it is not fine on a
printed flyer, which is a commercial use of someone else's trademark. It
is deliberately not used in `parent-flyer.html`. Worth re-rendering
without them before it appears on anything that goes to a printer.
