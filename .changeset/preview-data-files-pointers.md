---
"@foliwake/cli": minor
---

`foliwake preview` in a linked folder now sends data files and pointer files (file layer slice 4d,
foliwake/foliwake#119): besides pages and images, `.geojson`, `.mp3`, `.csv`, `.json` and `.txt` files, companion
records, narration sidecars, prepared companion files (`.shp.zip`) and `<file>.ptr` pointers. Data files over
256 KiB, the files pointers name, and smaller data files when the push would exceed 500 KB of files or the
server's 1 MB request limit are checked in one batch
and uploaded through the server's files API first; the push (`sources.push`) payload carries their pointers, never
the real file beside a pointer. Invalid pointers (`CONTENT_POINTER_INVALID`, `CONTENT_POINTER_MISMATCH`; they are
written by the Foliwake engine CLI's `asset add`), paths the push cannot carry, a symbolic-link `content/` and
pages or images too large for one push are refused before anything is uploaded. A pointer whose file is neither
stored nor here, a kind the site refuses and a sign-in that may not write files stop the preview before the push;
files uploaded until then stay stored. A server whose engine predates slice 4d is named with the engine it needs:
either its first batch check finds no files API (nothing is uploaded or pushed), or it receives the push and
refuses the data paths (the preview does not change). A folder of pages and images only is pushed as before.
