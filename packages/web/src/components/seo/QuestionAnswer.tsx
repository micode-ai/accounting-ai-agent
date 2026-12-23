/** A customer's question as a heading with its short answer right under it. */
export function QuestionAnswer({ title, answer }: { title: string; answer: string }) {
  return (
    <section>
      <h2 className="text-xl font-semibold text-gray-900 dark:text-white mb-3">{title}</h2>
      <p className="text-gray-700 dark:text-gray-300 leading-relaxed">{answer}</p>
    </section>
  );
}
