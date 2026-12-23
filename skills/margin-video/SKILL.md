---
name: margin-video
description: Edit video in Margin Videoshoot with the video_* tools — import clips and music, build sequences, cut and trim on the timeline, add transitions, titles, effects, colour, captions and audio mixing, then export an MP4. Use when the user asks to make, edit, cut, trim, combine, caption, title, score or export a video, or mentions Margin Videoshoot.
---

# Making videos in Margin Videoshoot

Margin Videoshoot is the user's video editor in Nebula, a Premiere-style editor. The video_* tools drive the same
editor the user sees: every edit appears on its timeline, is one undo step, and stays unsaved until the project is
saved. Work in the editor, not on files.

## Always work in this order

1. **Look first.** `video_state` shows the project (bin items and their ids), the active sequence and offline media.
   If nothing useful is open, use `video_files`, then `video_import` (clips, music, images) or `video_open` (a saved
   `.fcproj` project).
2. **Find the command.** The editor has about 750 commands, the same as its menus. Search with `video_commands`
   (`transition`, `graphics text`, `audio gain`, `timeline place`, `lumetri`, `caption`, `marker`, `speed`) and read
   the parameters it lists. Do not guess parameter names.
3. **Edit** with `video_command` `{command, params}`. Ids come from `video_state` and `sequence.inspect`.
4. **Check.** `video_command` `sequence.inspect` after each structural change; `video_view` after a visible change.
5. **Save or export only when asked.** `video_save` writes a new project file; `video_export` renders the sequence to
   a new MP4 (or full-quality MOV) in the Files folder. Neither replaces a file. Tell the user the file name returned.

## Reading a sequence

`sequence.inspect` returns `video` and `audio` arrays of tracks, top to bottom: `video[0]` is "Video 1" (V1),
`audio[1]` is "Audio 2" (A2). Each track has `items` (clips) and `transitions`. A clip's id is its **`clip`** field;
`item` is the bin item it came from; `startFrame`/`endFrame` place it on the timeline; `gainDb` is its audio gain.
A clip with sound has a linked audio clip on the matching audio track (same `startFrame`, its own `clip` id).

## Recipe: a finished video (verified end to end)

This order works. Ids in angle brackets come from `video_state` / `sequence.inspect`.

1. Import everything at once: `video_import` with the clips, the music and any images.
2. Sequence from the first clip (it takes the clip's size and rate):
   `file.newSequence {"name":"My video","fromItem":<intro item>}`
3. More clips back to back on V1: `timeline.place {"item":<item>,"track":"V1","seconds":4}` (the time where the
   previous clip ends), or `{"items":[a,b,c],"track":"V1","seconds":4}` for several in one step.
4. Music under everything on its own track: `timeline.place {"item":<music item>,"track":"A2","seconds":0,
   "duration":{"seconds":8}}` (`duration` trims it to the video's length; `"audioTrack":"new"` makes a new track).
5. Cross dissolve on each cut, on the *incoming* clip:
   `sequence.applyVideoTransition {"clip":<second V1 clip>,"effect":"cross_dissolve","frames":20,"edge":"in","align":"center"}`
   and the matching audio crossfade on its linked audio clip:
   `sequence.applyAudioTransition {"clip":<second A1 clip>,"effect":"constant_power","frames":20,"edge":"in","align":"center"}`.
   Without `clip` the transition goes on whatever is selected, so always pass it. Other transitions:
   `effects.list {"kind":"VideoTransition"}`.
6. Title over the opening: `graphics.newText {"text":"My title","seconds":3,"size":110,"position":[640,380],"time":0}`
   puts a text clip on the next free video track and returns its `clip`. Style it with
   `graphics.set {"clip":<title clip>,"props":{"align":"center","fill_color":"#ffffff","shadow":true,"font_style":"Bold"}}`.
   `position` is in sequence pixels (the centre of a 1280x720 frame is [640,360]). Templates: `graphics.template.list`.
7. Music level and fade: `clip.audioGain {"clips":[<music clip>],"mode":"set","db":-12}`, then a fade out with
   `sequence.applyAudioTransition {"clip":<music clip>,"effect":"constant_power","frames":45,"edge":"out"}`
   (`"edge":"in"` fades in).
8. Check with `sequence.inspect`: V1 has the cross dissolve between the two clips (`from`/`to` are their clip ids),
   A2's `gainDb` is -12 and it has a transition with `from` set and `to` null (the fade out).
9. `video_view` to look at the frame, then `video_export` (mp4) when the user wants the file.

## More recipes

| Goal | Commands |
| --- | --- |
| Cut at a time | `timeline.razor {"time":<ticks>,"track":"V1"}` (or `playhead.set {"seconds":2}` first) |
| Remove part and close the gap | `markers.markIn`/`markOut` then `sequence.extract`, or select and `edit.rippleDelete` |
| Trim, move, slip, slide | `timeline.trim`, `timeline.move`, `timeline.slip`, `timeline.slide` |
| Insert instead of overwrite | `timeline.place` with `"insert":true` |
| Speed up / slow down | `clip.speedDuration {"clips":[id],"speed":200}` |
| Colour | `lumetri.applyPreset {"name":…,"clips":[id]}`, or `effects.apply` then `effects.setParam` |
| Any effect | `effects.list {"kind":"Video"}`, `effects.apply {"clips":[id],"effect":"gaussian_blur"}`, `effects.setParam` |
| Animate | `effects.setParam` with `"keyframe":true` and `"time"`, twice (start and end values) |
| Captions | `captions.newTrack {"format":"Subtitle"}`, `captions.add {"text":…,"seconds":1,"durationSeconds":3}` |
| Markers | `video_commands` "marker" |
| More tracks | `sequence.addTracks {"video":1,"audio":1}` |
| Undo a mistake | `edit.undo` |

Times: `seconds` or `frame` are easiest; `time` is in ticks (`sequence.inspect` shows `start`/`end` in ticks next
to the frames).

## Limits to tell the user about

- Exports are rendered as Motion JPEG and turned into MP4 by FFmpeg when it is installed (or by Nebula's converter
  for short videos). Long MP4 exports without FFmpeg are refused; MOV export always works.
- Render previews, proxies, Project Manager and mask tracking report an error in this build.
- A reopened project reconnects clips this computer gave Margin Videoshoot before. Others show as offline until the
  user imports them again or uses File › Link Media.
- Closing projects, clearing history and changing preferences or shortcuts ask the user first.
