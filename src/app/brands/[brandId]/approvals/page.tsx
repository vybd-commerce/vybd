import Link from "next/link";
import { notFound } from "next/navigation";
import { DecideButtons } from "@/components/workspace/decide";
import { formIdOf, SURFACE_NAMES, timeAgo, toolTitle } from "@/components/workspace/format";
import { requirePrincipal } from "@/lib/session";
import { approvalsView, memberCtx, type KnowledgeCard, type ProductCard, type ResearchCard, type SupplierCard, type BeliefCard, type SettingCard } from "@/lib/surfaces";

export default async function ApprovalsPage({ params }: PageProps<"/brands/[brandId]/approvals">) {
  const { brandId } = await params;
  const { userId } = await requirePrincipal(`/brands/${brandId}/approvals`);
  const ctx = await memberCtx(userId, brandId);
  if (!ctx) notFound();
  const view = await approvalsView(ctx);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-4 py-8 md:px-8 md:py-12">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h1 className="font-display text-[34px] leading-[1.1] tracking-[-0.015em] text-ink">Approvals</h1>
          <Link href={`/brands/${brandId}/approvals/settings`} className="text-[14px] text-ink-2 underline-offset-2 hover:text-ink hover:underline">
            What needs approval →
          </Link>
        </div>
        <p className="mt-2 max-w-[520px] text-ink-2">
          Nothing on this list has happened yet. Approve it and it runs once; reject it and whoever asked is told. Only the owner decides; requests stay open until they do.
        </p>

        {view.items.length === 0 ? (
          <div className="arrive mt-10 rounded-2xl border border-dashed border-line px-6 py-12 text-center">
            <p className="font-display text-[24px] text-ink">You&rsquo;re all caught up</p>
            <p className="mt-1 text-ink-2">When an agent, an AI app or a member wants to change something, it shows up here first.</p>
          </div>
        ) : (
          <ul className="mt-8 space-y-4" aria-label="Waiting for a decision">
            {view.items.map((i) => (
              <li key={i.approvalId} className="arrive rounded-2xl border border-line bg-bg p-5 shadow-[0_1px_3px_rgb(15_27_51/0.06)]">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <h2 className="text-[16px] font-semibold text-ink">{toolTitle(i.tool)}</h2>
                  <span className="font-mono text-[12px] text-ink-3">{i.actionClass === "write_knowledge" ? "brand change" : i.actionClass.replace(/_/g, " ")}</span>
                </div>
                <p className="mt-1 text-[13px] text-ink-2">
                  {i.byPerson
                    ? `Proposed by ${i.requestedByName} on the web, ${timeAgo(i.createdAt)}.`
                    : i.surface === "mcp"
                      ? `Asked by an AI app ${i.requestedByName} connected (${SURFACE_NAMES.mcp}), ${timeAgo(i.createdAt)}.`
                      : `Asked by your brand agent for ${i.requestedByName}, from ${SURFACE_NAMES[i.surface] ?? i.surface}, ${timeAgo(i.createdAt)}.`}
                </p>

                {typeof i.input.reason === "string" && i.input.reason.trim() && (
                  <p className="mt-3 border-l-2 border-line pl-3 text-[14px] text-ink-2">
                    <span className="sr-only">Their note: </span>
                    {i.input.reason}
                  </p>
                )}

                {i.tainted && (
                  <p className="mt-3 rounded-lg bg-danger-soft px-3 py-2 text-[13px] text-danger">
                    This run read content from outside your brand (a web page). Check the change carefully.
                  </p>
                )}

                {i.research ? (
                  <ResearchChange card={i.research} canDecide={view.canDecide} pickFor={view.canDecide && approvable(i.research) > 1 ? i.approvalId : undefined} />
                ) : i.setting ? (
                  <SettingChange card={i.setting} />
                ) : i.belief ? (
                  <BeliefChange card={i.belief} />
                ) : i.supplier ? (
                  <SupplierChange card={i.supplier} />
                ) : i.product ? (
                  <ProductChange card={i.product} />
                ) : i.knowledge ? (
                  <KnowledgeChange card={i.knowledge} pickFor={view.canDecide && i.knowledge.kind === "add" && i.knowledge.items.length > 1 ? i.approvalId : undefined} />
                ) : i.changes ? (
                  <dl className="mt-4 divide-y divide-line rounded-xl border border-line">
                    {i.changes.map((ch) => (
                      <div key={ch.key} className="grid gap-1 px-4 py-3 sm:grid-cols-[140px_1fr] sm:gap-4">
                        <dt className="text-[13px] font-medium text-ink-2">{ch.label}</dt>
                        <dd className="text-[14px]">
                          {ch.from && (
                            <span className="block text-ink-3 line-through decoration-ink-3/60">
                              <span className="sr-only">Was: </span>
                              {ch.from}
                            </span>
                          )}
                          <span className="block text-ink">
                            <span className="sr-only">Becomes: </span>
                            {ch.to ?? <em className="text-ink-3">cleared</em>}
                          </span>
                        </dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <pre className="mt-4 overflow-x-auto rounded-xl bg-subtle p-4 font-mono text-[12px] text-ink-2">{JSON.stringify(i.input, null, 2)}</pre>
                )}

                {i.reasons.length > 0 && (
                  <div className="mt-4">
                    <h3 className="text-[12px] font-medium text-ink-3">Why it needs you</h3>
                    <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[13px] text-ink-2">
                      {i.reasons.map((r) => (
                        <li key={r}>{r}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="mt-5 flex flex-col gap-3 border-t border-line pt-4 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-[12px] text-ink-3">Open until {view.canDecide ? "you decide" : "the owner decides"}</p>
                  {view.canDecide ? (
                    <DecideButtons
                      brandId={brandId}
                      approvalId={i.approvalId}
                      approveBlocked={i.research?.secondLook === "needed" && !i.research.review ? "Waiting for a teammate’s second look." : undefined}
                      batch={
                        i.research && approvable(i.research) > 1
                          ? approvable(i.research)
                          : i.knowledge?.kind === "add" && i.knowledge.items.length > 1
                            ? i.knowledge.items.length
                            : undefined
                      }
                    />
                  ) : (
                    <p className="text-[13px] text-ink-2">Waiting for the owner to decide.</p>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/**
 * Research claims to add to the brand's competitor records, each with its source, the quote our server found on that
 * page, and what the checks flagged. `pickFor`: the approval whose claims the owner may tick on and off.
 */
function ResearchChange({ card, canDecide, pickFor }: { card: ResearchCard; canDecide: boolean; pickFor?: string }) {
  const flagged = card.claims.filter((c) => c.needsSecondLook).length;
  return (
    <>
      <p className="mt-4 text-[13px] text-ink-2">
        Our server found each quote on its page.{" "}
        {flagged > 0 && `${flagged} of ${card.claims.length} ${flagged === 1 ? "is" : "are"} flagged: prices, single sources or clashes with what the brain says. `}
        {pickFor && "Untick anything you don’t want added."}
      </p>
      {card.secondLook === "needed" && !card.review && (
        <p className="mt-2 rounded-lg bg-subtle px-3 py-2 text-[13px] text-ink">
          {card.waitingFor
            ? `Waiting for ${card.waitingFor.names.join(" or ")} to give the flagged claims a second look. If they haven’t within ${hoursUntil(card.waitingFor.openAt)}, anyone on the team can.`
            : "Waiting for a teammate’s second look at the flagged claims, on their Competitors page."}{" "}
          {canDecide ? "You can reject now; approving opens once they’ve looked." : "Then the owner decides."}
        </p>
      )}
      {card.review && (
        <p className="mt-2 rounded-lg bg-subtle px-3 py-2 text-[13px] text-ink">
          {card.review.by} gave the flagged claims a second look{card.review.struck ? ` and struck ${card.review.struck}; struck claims can’t be added.` : " and kept them all."}
        </p>
      )}
      {card.secondLook === "no_teammate" && (
        <p className="mt-2 rounded-lg bg-subtle px-3 py-2 text-[13px] text-ink">
          {canDecide ? "Nobody else on the team could give the flagged claims a second look, so check them yourself." : "Nobody else on the team could give the flagged claims a second look; the owner checks them."}
        </p>
      )}
      <ul className="mt-2 divide-y divide-line rounded-xl border border-line" aria-label={`${card.claims.length} claim${card.claims.length === 1 ? "" : "s"} to add`}>
        {card.claims.map((c, n) => (
          <li key={n} className={`py-3 pr-4 ${pickFor ? "flex gap-3 pl-3" : "pl-4"}`}>
            {pickFor &&
              (c.struck ? (
                <span className="mt-1 size-4 shrink-0" aria-hidden />
              ) : (
                <input
                  type="checkbox"
                  form={formIdOf(pickFor)}
                  name="only"
                  value={n}
                  defaultChecked
                  aria-label={`Add “${c.claim}”`}
                  className="mt-1 size-4 shrink-0 accent-[var(--accent)]"
                />
              ))}
            <div className={`min-w-0 flex-1 ${c.struck ? "opacity-60" : ""}`}>
              <p className="text-[12px] text-ink-3">
                {c.subject} · {c.field}
                {c.struck ? (
                  <span className="ml-2 font-medium text-danger">Struck in the second look</span>
                ) : (
                  c.needsSecondLook && <span className="ml-2 font-medium text-ink-2">Flagged</span>
                )}
              </p>
              <p className={`mt-0.5 text-[14px] font-medium text-ink ${c.struck ? "line-through decoration-ink-3/60" : ""}`}>{c.claim}</p>
              <blockquote className="mt-1.5 border-l-2 border-line pl-3 text-[13px] text-ink-2">
                <span className="sr-only">Quote on the page: </span>“{c.quote}”
              </blockquote>
              <p className="mt-1.5 text-[12px] text-ink-3">
                <a href={c.sourceUrl} target="_blank" rel="noopener noreferrer nofollow" className="underline underline-offset-2 hover:text-ink">
                  {c.site}
                </a>
                {c.sourceDate && ` · dated ${c.sourceDate}`}
                {` · ${c.sources >= 2 ? `${c.sources} websites agree` : "one source"}`}
              </p>
              {c.question && <p className="mt-1 text-[12px] text-ink-3">Answers: {c.question}</p>}
              {c.clashesWith.length > 0 && (
                <p className="mt-1.5 rounded-lg bg-danger-soft px-3 py-2 text-[13px] text-danger">
                  The brain already says: {c.clashesWith.map((x) => `“${x}”`).join(", ")}. Approving adds this beside it.
                </p>
              )}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

/** "5 hours" until a time, at least 1. */
function hoursUntil(at: Date) {
  const h = Math.max(1, Math.ceil((at.getTime() - Date.now()) / 3_600_000));
  return `${h} hour${h === 1 ? "" : "s"}`;
}

/** Claims the owner can still approve: all but those struck in the second look. */
const approvable = (card: ResearchCard) => card.claims.filter((c) => !c.struck).length;

/** What a knowledge request would do: the items to add, the changes to one item, or the item to delete. */
/** `pickFor`: the approval whose items the owner may tick on and off (a batch): each gets a checkbox in its decide form. */
function KnowledgeChange({ card, pickFor }: { card: KnowledgeCard; pickFor?: string }) {
  if (card.kind === "missing") {
    return <p className="mt-4 rounded-xl bg-subtle px-4 py-3 text-[14px] text-ink-2">The item this request is about no longer exists. Approving it will fail; reject it.</p>;
  }
  if (card.kind === "add") {
    return (
      <>
      {pickFor && <p className="mt-4 text-[13px] text-ink-2">Untick anything you don&rsquo;t want added; the rest is added when you approve.</p>}
      <ul className={`${pickFor ? "mt-2" : "mt-4"} divide-y divide-line rounded-xl border border-line`} aria-label={`${card.items.length} item${card.items.length === 1 ? "" : "s"} to add`}>
        {card.items.map((it, n) => (
          <li key={n} className={`py-3 pr-4 ${pickFor ? "flex gap-3 pl-3" : "pl-4"}`}>
            {pickFor && (
              <input
                type="checkbox"
                form={formIdOf(pickFor)}
                name="only"
                value={n}
                defaultChecked
                aria-label={`Add “${it.title}”`}
                className="mt-1 size-4 shrink-0 accent-[var(--accent)]"
              />
            )}
            <div className="min-w-0 flex-1">
            <p className="text-[14px] font-medium text-ink">
              <span className="sr-only">New item: </span>
              {it.title}
            </p>
            {it.fullText ? (
              <div className="group/text">
                <p className="mt-1 line-clamp-6 whitespace-pre-line text-[14px] text-ink-2 group-has-[details[open]]/text:hidden">{it.text}</p>
                <details className="group">
                  <summary className="mt-1 cursor-pointer list-none text-[13px] font-medium text-ink underline decoration-line underline-offset-2 hover:decoration-ink [&::-webkit-details-marker]:hidden">
                    <span className="group-open:hidden">Show all</span>
                    <span className="hidden group-open:inline">Show less</span>
                  </summary>
                  <p className="mt-1 max-h-[60vh] overflow-y-auto whitespace-pre-line rounded-lg bg-subtle px-3 py-2 text-[14px] text-ink-2">{it.fullText}</p>
                  {it.chars > it.fullText.length && (
                    <p className="mt-1 text-[12px] text-ink-3">
                      Showing the first {it.fullText.length.toLocaleString("en-US")} of {it.chars.toLocaleString("en-US")} characters. The rest is on the item&rsquo;s page once it&rsquo;s added.
                    </p>
                  )}
                </details>
              </div>
            ) : (
              <p className="mt-1 whitespace-pre-line text-[14px] text-ink-2">{it.text}</p>
            )}
            <p className="mt-1.5 text-[12px] text-ink-3">
              {it.visibility}
              {it.uploaded ? ` · uploaded file ${it.origin ?? ""}, ${it.chars.toLocaleString("en-US")} characters of text` : it.origin && ` · from ${it.origin}`}
            </p>
            {(it.replaces || it.checkBy) && (
              <p className="mt-1.5 text-[13px] text-ink-2">
                {it.replaces && <>Replaces “{it.replaces}”: search stops using that one.</>}
                {it.replaces && it.checkBy && " "}
                {it.checkBy && <>Check again by {it.checkBy}.</>}
              </p>
            )}
            {it.unchecked && (
              <p className="mt-1.5 rounded-lg bg-danger-soft px-3 py-2 text-[13px] text-ink">
                <span className="font-medium">Sources not checked.</span> This cites web pages Vybd didn&rsquo;t load, so its facts and prices may be wrong or
                out of date. For competitor facts and market figures, ask Claude to use its research or market snapshot tools, which check every quote.
              </p>
            )}
            {it.similar.length > 0 && (
              <p className="mt-1.5 rounded-lg bg-subtle px-3 py-2 text-[13px] text-ink-2">
                Already in the brain with a similar title: {it.similar.map((x) => `“${x.title}”`).join(", ")}. If this one supersedes it, approve, then
                mark the old one as replaced on its page.
              </p>
            )}
            </div>
          </li>
        ))}
      </ul>
      </>
    );
  }
  if (card.kind === "delete") {
    return (
      <div className="mt-4 rounded-xl border border-line px-4 py-3">
        <p className="text-[14px] font-medium text-danger">Delete “{card.title}” and all its versions</p>
        {card.excerpt && <p className="mt-1 line-clamp-4 whitespace-pre-line text-[14px] text-ink-3 line-through decoration-ink-3/60">{card.excerpt}</p>}
      </div>
    );
  }
  return (
    <div className="mt-4">
      <p className="text-[14px] text-ink-2">
        “{card.title}”{card.baseVersion !== null && `, edited from version ${card.baseVersion}`}
      </p>
      {card.changes.length === 0 ? (
        <p className="mt-2 text-[14px] text-ink-3">This request changes nothing.</p>
      ) : (
        <dl className="mt-2 divide-y divide-line rounded-xl border border-line">
          {card.changes.map((ch) => (
            <div key={ch.label} className="grid gap-1 px-4 py-3 sm:grid-cols-[140px_1fr] sm:gap-4">
              <dt className="text-[13px] font-medium text-ink-2">{ch.label}</dt>
              <dd className="text-[14px]">
                {ch.from && (
                  <span className="block whitespace-pre-line text-ink-3 line-through decoration-ink-3/60">
                    <span className="sr-only">Was: </span>
                    {ch.from}
                  </span>
                )}
                <span className="block whitespace-pre-line text-ink">
                  <span className="sr-only">Becomes: </span>
                  {ch.to ?? <em className="text-ink-3">cleared</em>}
                </span>
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

/** A change to the brand's approval settings, with a warning when it removes a check. */
function SettingChange({ card }: { card: SettingCard }) {
  return (
    <div className="mt-4">
      <KnowledgeChange card={{ kind: "update", title: card.name, baseVersion: null, changes: card.changes }} />
      {card.lessProtection && <p className="mt-3 rounded-lg bg-danger-soft px-3 py-2 text-[13px] text-danger">Less protection: {card.lessProtection}</p>}
    </div>
  );
}

const BELIEF_KINDS = { voice: "voice", value: "value", rule: "rule" } as const;

/** What a belief request would do, with what it would catch or stop protecting. */
function BeliefChange({ card }: { card: BeliefCard }) {
  if (card.kind === "missing") {
    return <p className="mt-4 rounded-xl bg-subtle px-4 py-3 text-[14px] text-ink-2">The belief this request is about no longer exists. Approving it will fail; reject it.</p>;
  }
  const effects = card.effects.length > 0 && (
    <ul className="mt-3 space-y-1.5" aria-label="What this changes beyond the words">
      {card.effects.map((e) => (
        <li key={e} className={`rounded-lg px-3 py-2 text-[13px] ${e.startsWith("Less protection") ? "bg-danger-soft text-danger" : "bg-subtle text-ink-2"}`}>
          {e}
        </li>
      ))}
    </ul>
  );
  if (card.kind === "add") {
    return (
      <div className="mt-4">
        <div className="rounded-xl border border-line px-4 py-3">
          <p className="text-[12px] font-medium uppercase tracking-wide text-ink-3">New {BELIEF_KINDS[card.beliefKind]}</p>
          <p className="mt-0.5 text-[15px] text-ink">{card.text}</p>
          <p className="mt-1 text-[13px] text-ink-2">{card.enforced ? `Enforced: ${card.enforced}, from anyone.` : card.beliefKind === "rule" ? "Not enforced: agents follow it." : "Agents follow it."}</p>
        </div>
        {effects}
      </div>
    );
  }
  return (
    <div className="mt-4">
      <KnowledgeChange card={{ kind: "update", title: card.title, baseVersion: card.baseVersion, changes: card.changes }} />
      {effects}
    </div>
  );
}

/** What a supplier request would do. A member sees only that one is waiting: supplier details are for the owner and admins. */
function SupplierChange({ card }: { card: SupplierCard }) {
  if (card.kind === "hidden") return <p className="mt-4 rounded-xl bg-subtle px-4 py-3 text-[14px] text-ink-2">A change to the brand&rsquo;s suppliers. Only the owner and admins see the details.</p>;
  if (card.kind === "missing") {
    return <p className="mt-4 rounded-xl bg-subtle px-4 py-3 text-[14px] text-ink-2">The supplier this request is about no longer exists. Approving it will fail; reject it.</p>;
  }
  if (card.kind === "delete") {
    return (
      <div className="mt-4 rounded-xl border border-line px-4 py-3">
        <p className="text-[14px] font-medium text-danger">Delete supplier “{card.title}”</p>
        {card.variants > 0 && (
          <p className="mt-1 text-[13px] text-ink-2">
            It&rsquo;s removed from the {card.variants} product variant{card.variants === 1 ? "" : "s"} it supplies; the products stay.
          </p>
        )}
      </div>
    );
  }
  if (card.kind === "update") return <KnowledgeChange card={card} />;
  return (
    <div className="mt-4 rounded-xl border border-line px-4 py-3">
      <p className="text-[14px] font-medium text-ink">
        <span className="sr-only">New supplier: </span>
        {card.name}
      </p>
      {card.facts.length > 0 ? (
        <ul className="mt-1 space-y-0.5 text-[13px] text-ink-2">
          {card.facts.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-[13px] text-ink-3">No other details.</p>
      )}
    </div>
  );
}

/** What a product request would do: the new product and its variants, the changes to one, or the one to delete. */
function ProductChange({ card }: { card: ProductCard }) {
  if (card.kind === "missing") {
    return <p className="mt-4 rounded-xl bg-subtle px-4 py-3 text-[14px] text-ink-2">The product this request is about no longer exists. Approving it will fail; reject it.</p>;
  }
  if (card.kind === "delete") {
    return (
      <div className="mt-4 rounded-xl border border-line px-4 py-3">
        <p className="text-[14px] font-medium text-danger">
          Delete “{card.title}”, its {card.variants} variant{card.variants === 1 ? "" : "s"} and its history
        </p>
      </div>
    );
  }
  if (card.kind === "update") return <KnowledgeChange card={card} />;
  return (
    <div className="mt-4 rounded-xl border border-line">
      <div className="px-4 py-3">
        <p className="text-[14px] font-medium text-ink">
          <span className="sr-only">New product: </span>
          {card.title}
        </p>
        {card.facts.length > 0 && <p className="mt-0.5 text-[12px] text-ink-3">{card.facts.join(" · ")}</p>}
      </div>
      {card.variants.length > 0 && (
        <table className="w-full border-t border-line text-left text-[13px]">
          <caption className="sr-only">Variants</caption>
          <thead className="text-ink-3">
            <tr>
              <th scope="col" className="px-4 py-2 font-medium">Variant</th>
              <th scope="col" className="px-2 py-2 font-medium">SKU</th>
              <th scope="col" className="px-2 py-2 text-right font-medium">Price ({card.currency})</th>
              <th scope="col" className="px-4 py-2 text-right font-medium">Stock</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line text-ink">
            {card.variants.map((v) => (
              <tr key={v.title}>
                <td className="px-4 py-2">{v.title}</td>
                <td className="px-2 py-2 font-mono text-[12px] text-ink-2">{v.sku ?? "–"}</td>
                <td className="px-2 py-2 text-right tabular-nums">{v.price}</td>
                <td className="px-4 py-2 text-right tabular-nums text-ink-2">{v.stock ?? "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
