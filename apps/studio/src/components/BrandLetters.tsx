export function BrandLetters() {
  return <>{Array.from('samppl', (letter, i) => <i key={i}>{letter}</i>)}</>
}
