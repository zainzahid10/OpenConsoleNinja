const cart = [
  { name: 'Tea', price: 80, qty: 3 },
  { name: 'Samosa', price: 50, qty: 4 },
];

console.log('Shop is open');

let total = 0;
for (const item of cart) {
  total += item.price * item.qty;
  console.log(item.name, item.price * item.qty);
}

console.log(total);
console.log(cart[0]);

if (total > 400) console.warn('Discount:', total * 0.1);
if (total > 900) console.log('Free delivery');
console.error('Out of stock:', { name: 'Biscuit', qty: 0 });
