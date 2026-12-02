---
'@foliwake/server': patch
'@foliwake/site-check': patch
---

Site code may have an `editor/` folder: data that authoring tools read, such as a palette or block metadata. The
code proxy (`codeRoute` / `codeHandler`) now serves its files like the other site code, and `site-check` counts it
as site code. Pages never load it.
