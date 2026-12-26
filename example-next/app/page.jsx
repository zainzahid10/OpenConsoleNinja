import Counter from './counter';

export default async function Page() {
  const items = ['Tea', 'Coffee'];
  console.log('server items', items);

  return (
    <main>
      <h1>{items.join(', ')}</h1>
      <Counter price={80} />
    </main>
  );
}
