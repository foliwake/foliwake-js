---
"@foliwake/cli": minor
---

`foliwake preview` in a linked folder now sends data files and pointer files (file layer slice 4d,
foliwake/foliwake#119): besides pages and images, `.geojson`, `.mp3`, `.csv`, `.json` and `.txt` files, companion
records, narration sidecars, prepared companion files (`.shp.zip`) and `<file>.ptr` pointers. Data files over
256 KiB and the files pointers name are checked in one batch and uploaded through the server's files API first; the
push carries their pointers, never the real file beside a pointer. Invalid pointers are refused before anything is
sent (`CONTENT_POINTER_INVALID`, `CONTENT_POINTER_MISMATCH`), and so are a pointer whose file is neither stored nor
here, a kind the site refuses and a sign-in that may not write files. A server whose engine predates slice 4d
refuses such a folder; the CLI names the engine it needs and sends nothing. A folder of pages and images only is
pushed as before.
