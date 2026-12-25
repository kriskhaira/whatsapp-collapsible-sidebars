# WhatsApp Collapsible Sidebars — fork

Fork of [WhatsApp Collapsible Sidebars](https://greasyfork.org/en/scripts/584118-whatsapp-collapsible-sidebars) by JackMBurch (original by imxitiz), GPLv3.

## Changes from v1.2

- The chat-list caret now follows the edge while you drag the resize handle. In v1.2 it stayed at the old width until the window was resized.
- The carets hide when a WhatsApp popover (emoji/GIF picker, menu, dialog) covers them, and clicks pass through to it. In v1.2 they floated on top of the picker.
- A narrow window works (1.3.0). WhatsApp keeps the page 748px wide and scrolls sideways below that, which cuts the chat off. Now the list shrinks first, then turns into avatars with initials and the unread badge, then the icon rail hides, so the open chat always fits. Widening the window brings back the width you set. A small button under the avatars brings the rail back meanwhile, and the search icon opens the list over the chat.
- The divider moves the list to any width in any window (1.4.0). In a window too narrow for that width the list lies over the chat for the moment, so you can read the full names: a click on a chat or in the open chat, or dragging it back, returns the avatars, and your saved width stays as it was. Under 220px a row is the name alone; under 120px it is the avatar and initials.
- Initials (1.5.1): two words give the first letter of each, three or more the first letter of the first three, small joining words aside (Blue Lotus Studio, BLS). One word gives its first letter and next consonant (Marbles, MR), or its second letter when there is none (Lee, LE).
- Searching from the thin list (1.5.2): the list opens over the chat while you choose. Pick a result, or click in the chat, and it goes thin again with the results still there, each a picture with initials (hover for the name, date and words). Click the search icon to open it again, or the ✕ to clear it.
- The divider is a hairline until you point at it.
- The script starts on every WhatsApp Web address (1.5.4). A link to a phone number loads `/send?phone=…`, where v1.2 to 1.5.3 never started, so the divider and carets were missing until a reload.
- From 748px up nothing changes by itself.

## Tests

`sh test.sh` runs both, offline:

- `test/units.mjs`: which pane gives way at which width, and the initials.
- `test/smoke.mjs`: the whole script on a small made-up page (`test/skeleton.html`) in a headless Chrome of its own: widths, initials, badges, the divider.

## Install

With Violentmonkey or Tampermonkey: [whatsapp-collapsible-sidebars.user.js](https://raw.githubusercontent.com/kriskhaira/whatsapp-collapsible-sidebars/main/whatsapp-collapsible-sidebars.user.js). Turn off the Greasy Fork version so the two don't both run.

The fix has been reported upstream; once a fixed upstream version is out, switch back to it.
