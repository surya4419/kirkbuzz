import { Link, useParams } from 'react-router-dom';
import data from '../data/staticMatches.json';
import NotFound from './NotFound.jsx';
import { formatMatchDate, formText, roleLabel } from './staticMatchHelpers.js';

function FormGuide({ form }) {
  if (form.length === 0) return <span className="text-ink-muted">No matches yet</span>;
  return (
    <span>
      <span className="sr-only">{formText(form)}</span>
      <span aria-hidden="true" className="inline-flex gap-1">
        {form.map((f, i) => (
          <span
            key={i}
            className={`inline-block min-w-[1.5rem] rounded-full border px-1 text-center text-sm font-bold ${f === 'W' ? 'border-four bg-four text-surface' : 'border-border text-ink-muted'}`}
          >
            {f}
          </span>
        ))}
      </span>
    </span>
  );
}

function TeamCard({ team, idx }) {
  const h = `um-team-${idx}`;
  return (
    <section aria-labelledby={h} className="card">
      <h2 id={h} className="font-display text-xl font-bold">
        {team.name} <span className="text-base font-normal text-ink-muted">({team.short})</span>
      </h2>
      <p className="mt-1">{team.about}</p>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <dt className="text-ink-muted">Captain</dt>
        <dd>{team.captain}</dd>
        <dt className="text-ink-muted">Coach</dt>
        <dd>{team.coach}</dd>
        <dt className="text-ink-muted">Home ground</dt>
        <dd>{team.home}</dd>
        <dt className="text-ink-muted">Form (latest first)</dt>
        <dd>
          <FormGuide form={team.form} />
        </dd>
      </dl>
      <h3 className="mt-3 font-display text-lg font-bold">Probable XI</h3>
      <ol className="mt-1 list-decimal divide-y divide-border pl-6">
        {team.probableXI.map((p) => (
          <li key={p.name} className="py-1">
            {p.name}
            {p.name === team.captain ? ' (c)' : ''}
            {p.role === 'wicketkeeper' ? ' (wk)' : ''} <span className="text-sm text-ink-muted">{roleLabel(p.role)}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

export default function UpcomingMatch() {
  const { id } = useParams();
  const match = data.upcoming.find((m) => m.id === id);
  if (!match) return <NotFound />;
  return (
    <section aria-labelledby="um-h" className="space-y-3">
      <Link to="/?tab=upcoming" className="inline-flex items-center text-sm text-accent underline">
        Back to upcoming matches
      </Link>
      <div className="rounded-xl bg-header px-4 py-3 text-header-ink">
        <h1 id="um-h" className="font-display text-2xl font-bold">
          {match.teamA} vs {match.teamB}
        </h1>
        <p className="text-sm opacity-80">
          {formatMatchDate(match.date)}, {match.startTime} · {match.venue}
        </p>
      </div>
      <p className="text-sm text-ink-muted">Probable teams. The final XIs are named at the toss.</p>
      <section aria-labelledby="um-h2h" className="card">
        <h2 id="um-h2h" className="card-title font-display font-bold">Head to head this season</h2>
        {match.headToHead.length === 0 ? (
          <p>First meeting this season.</p>
        ) : (
          <ul className="list-disc pl-5">
            {match.headToHead.map((m) => (
              <li key={m.id}>
                <Link to={`/results/${m.id}`} className="inline-flex items-center text-accent underline">
                  {formatMatchDate(m.date)}
                </Link>
                : {m.result}
              </li>
            ))}
          </ul>
        )}
      </section>
      <div className="grid gap-3 md:grid-cols-2">
        {match.teams.map((t, i) => (
          <TeamCard key={t.name} team={t} idx={i} />
        ))}
      </div>
    </section>
  );
}