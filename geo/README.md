# Coastlines and country borders drawn over the PM2.5 layer

`w110.json` (zoom 2–4) and `w50.json` (zoom 5 and closer) hold the arcs of the countries of
[world-atlas](https://github.com/topojson/world-atlas) 2.0.2 (`countries-110m.json`, `countries-50m.json`), which are made from
[Natural Earth](https://www.naturalearthdata.com) 1:110m and 1:50m (public domain). Format: `{scale, translate, coast, border}`;
each arc is a flat list of delta-encoded quantised x, y (TopoJSON's encoding): lon = x·scale[0] + translate[0],
lat = y·scale[1] + translate[1]. `coast` are arcs used by one country, `border` by two.

world-atlas: Copyright 2013-2019 Michael Bostock

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided
that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR
CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT,
NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
