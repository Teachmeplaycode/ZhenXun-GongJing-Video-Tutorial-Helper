# Recall integration

The bundled source is from the matching local Recall checkout commit
`11691f216072b7757ef7cd1287f9002ba426d6ad`. The frontend uses Vue and its original
IndexedDB library. FrameSeek builds it into `front/public/study/` so it opens
inside the fixed navigation on the same origin. FrameSeek's local Recall API is
mounted at `/api/study/recall`, separately from FrameSeek's own API.

Recall banks and quiz drafts belong to the browser origin serving this workspace.
Open the bundled import page to bring in study materials or existing bank files.

Recall keeps its model settings in a separate local database. The settings UI is
the normal way to configure them. Explicit process defaults for embedded Recall
are `REVIEW_DEEPSEEK_API_KEY`, `REVIEW_DEEPSEEK_BASE_URL`,
`REVIEW_DEEPSEEK_MODEL`, and `REVIEW_OLLAMA_HOST_URL`. These are independent of
the FrameSeek provider settings.
