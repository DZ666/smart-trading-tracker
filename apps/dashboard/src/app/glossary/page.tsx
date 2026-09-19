import Link from "next/link";
import { GLOSSARY, GLOSSARY_SECTIONS } from "@/lib/glossary";

export const metadata = { title: "Термины — smart-trading-tracker" };

/**
 * Тот же словарь, что и во всплывающих подсказках, целиком и на одном
 * экране. Подсказка отвечает на вопрос «что это» не отрываясь от цифры;
 * сюда приходят, когда нужно разобраться со всей моделью сразу, и сюда
 * же ведут ссылки «Все термины →» из подсказок.
 */
export default function GlossaryPage() {
  return (
    <>
      <h1>Термины</h1>
      <p className="sub">
        Расшифровки, которые всплывают при наведении на подписи в интерфейсе.
        Пороги подставлены из кода: если их поменять, эта страница поменяется вместе с ними.
      </p>

      {GLOSSARY_SECTIONS.map((section) => (
        <section key={section.title} style={{ marginTop: 24 }}>
          <h2>{section.title}</h2>
          <div className="gloss-grid">
            {section.keys.map((key) => {
              const entry = GLOSSARY[key];
              if (!entry) return null;
              return (
                <article key={key} id={key} className="gloss-card">
                  <h3>{entry.term}</h3>
                  <p className="g-short">{entry.short}</p>
                  {entry.detail ? <p className="g-detail">{entry.detail}</p> : null}
                  {entry.rule ? <p className="g-rule">{entry.rule}</p> : null}
                  {entry.links?.length ? (
                    <div className="g-links">
                      {entry.links.map((l) =>
                        l.href.startsWith("/") ? (
                          <Link key={l.href} href={l.href}>{l.label}</Link>
                        ) : (
                          <a key={l.href} href={l.href} target="_blank" rel="noreferrer noopener">
                            {l.label} ↗
                          </a>
                        ),
                      )}
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        </section>
      ))}
    </>
  );
}
