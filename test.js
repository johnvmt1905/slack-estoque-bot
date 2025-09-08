import "dotenv/config";

const resp = await fetch(process.env.APPSCRIPT_WEBAPP_URL, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    secret: process.env.SHARED_SECRET,
    op: "entrada",
    userId: "UXXXX",
    item: { cod: "ABC123", qtd: 5, descricao: "Peça teste" }
  }),
});
console.log(await resp.json());
