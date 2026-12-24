# WhatsApp Collapsible Sidebars — fork

Fork of [WhatsApp Collapsible Sidebars](https://greasyfork.org/en/scripts/584118-whatsapp-collapsible-sidebars) by JackMBurch (original by imxitiz), GPLv3.

## Changes from v1.2

- The chat-list caret now follows the edge while you drag the resize handle. In v1.2 it stayed at the old width until the window was resized.
- The carets hide when a WhatsApp popover (emoji/GIF picker, menu, dialog) covers them, and clicks pass through to it. In v1.2 they floated on top of the picker.
- A narrow window works (1.3.0). WhatsApp keeps the page 748px wide and scrolls sideways below that, which cuts the chat off. Now the list shrinks first, then turns into avatars with initials and the unread badge, then the icon rail hides, so the open chat always fits. Widening the window brings back the width you set. A small button under the avatars brings the rail back meanwhile, and the search icon opens the list over the chat.
- Dragging the divider too thin for a name and a time snaps the list to the same avatars, at any window width.
- From 748px up nothing else changes.

## Tests

`node test/units.mjs`: which pane gives way at which width, and the initials. Offline.

## Install

With Violentmonkey or Tampermonkey: [whatsapp-collapsible-sidebars.user.js](https://raw.githubusercontent.com/kriskhaira/whatsapp-collapsible-sidebars/main/whatsapp-collapsible-sidebars.user.js). Turn off the Greasy Fork version so the two don't both run.

The fix has been reported upstream; once a fixed upstream version is out, switch back to it.
