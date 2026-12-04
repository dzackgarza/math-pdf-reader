export function fakeAssistant() {
  const entries: Record<string, unknown> = {};
  const locations: Record<string, string> = {};
  const moves: string[] = [];
  let created = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      const entry = pathname.match(
        /^\/api\/experimental\/session\/([^/]+)\/instructions\/entries\/(.+)$/,
      );
      if (entry && request.method === "PUT") {
        entries[`${entry[1]}/${entry[2]}`] = (
          (await request.json()) as { value: unknown }
        ).value;
        return new Response(null, { status: 204 });
      }
      if (pathname === "/api/session" && request.method === "POST") {
        const body = (await request.json()) as {
          location: { directory: string };
        };
        const id = created++ === 0 ? "ses_fake" : `ses_fake_${created}`;
        locations[id] = body.location.directory;
        return Response.json({ data: { id } });
      }
      const session = pathname.match(/^\/api\/session\/([^/]+)$/);
      if (session && request.method === "GET") {
        const id = session[1]!;
        return locations[id] === undefined
          ? new Response(null, { status: 404 })
          : Response.json({
              data: { id, location: { directory: locations[id] } },
            });
      }
      const move = pathname.match(/^\/api\/session\/([^/]+)\/move$/);
      if (move && request.method === "POST") {
        const body = (await request.json()) as { directory: string };
        locations[move[1]!] = body.directory;
        moves.push(`${move[1]}:${body.directory}`);
        return Response.json({ data: {} });
      }
      if (pathname === "/api/pair") return Response.json({ code: "code" });
      return Response.json({ data: {} });
    },
  });
  return {
    entries,
    locations,
    moves,
    port: Number(server.url.port),
    stop: () => server.stop(true),
  };
}
