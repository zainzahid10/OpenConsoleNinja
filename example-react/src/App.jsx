import { useEffect, useState } from 'react';
import { bill } from './bill.js';

export default function App() {
  const [qty, setQty] = useState(1);
  const total = bill(80, qty);
  console.log('total', total);

  useEffect(() => {
    console.log({ name: 'Tea', qty });
  }, [qty]);

  function add(event) {
    console.warn('click', event.type);
    setQty(qty + 1);
  }

  return (
    <main>
      <h1>Tea: Rs {total}</h1>
      <button onClick={add}>One more</button>
    </main>
  );
}
