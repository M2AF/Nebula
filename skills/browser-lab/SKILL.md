---
name: browser-lab
description: Complete the visual verification exercise on the local Browser lab fixture.
---

1. Call browser_observe with visual=true. The blue square is drawn on a canvas.
2. Use browser_click_point with the center of the square. Use 0–999 for both axes, from the image top left to bottom right.
3. Call browser_observe with visual=false. Read the verified code from the status line.
4. If the page still says it is waiting, visually observe again and adjust the coordinates.
5. Return the observed code and the page URL.
## Fixture precondition and stopping condition

Confirm the current page is the intended local Browser lab fixture and observe its current status before clicking. After at most two unsuccessful coordinate corrections, report the visible status and URL rather than looping. A code is verified only when read from the resulting status; never infer one from a click succeeding.
