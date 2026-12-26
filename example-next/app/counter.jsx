'use client';
import { useState } from 'react';

export default function Counter({ price }) {
  const [qty, setQty] = useState(1);

  async function add() {
    console.log('adding', qty + 1);
    const response = await fetch('/api/price?qty=' + (qty + 1));
    const data = await response.json();
    console.log(data);
    setQty(qty + 1);
  }

  return <button onClick={add}>Total {price * qty}</button>;
}
