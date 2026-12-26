export async function GET(request) {
  const qty = Number(new URL(request.url).searchParams.get('qty'));
  console.log('price for', qty);
  return Response.json({ qty, total: qty * 80 });
}
