# Third-party code in tests/meeting-ui/

## Galène

2gether speaks the protocol of [Galène](https://galene.org/) and reuses parts of
its web client.  This folder is the meeting page that 2gether used to serve; it is
kept only as a test fixture for tests/video-integrity.mjs and tests/bench-servers.mjs
(`-static tests/meeting-ui`), and the shared files are links to web/.  Galène is Copyright (c) 2020-2026 by Juliusz Chroboczek and
is distributed under the MIT licence (reproduced below and in the header of
each file).

Used unchanged:

- `settings.js` – settings storage.
- `filter.js` – video filters (mirror, rotate, background blur).
- `background-blur-worker.js` – background-blur worker; the blur filter is
  only offered when `/third-party/tasks-vision/` (MediaPipe) is installed,
  exactly as in Galène.

Adapted:

- `camera-test.js` – colours changed to match the dark theme.
- `group.js` – the behaviour (login automaton, media handling, chat commands,
  protocol callbacks) follows Galène's `galene.js`; the user interface is
  2gether's own.

```
Copyright (c) 2020 by Juliusz Chroboczek.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.  IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

## Lucide icons

The inline SVG icons in `group.js` and `galene.html` are from
[Lucide](https://lucide.dev/), ISC licence:

```
Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part
of Feather (MIT). All other copyright (c) for Lucide are held by Lucide
Contributors 2022.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY
SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER
RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF
CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN
CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```
