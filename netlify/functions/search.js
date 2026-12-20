export async function handler(event) {
  const q = (event.queryStringParameters?.q || "").trim().slice(0, 120);

  return {
    statusCode: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=60"
    },
    body: JSON.stringify({
      ok: true,
      query: q,
      items: []
    })
  };
}
