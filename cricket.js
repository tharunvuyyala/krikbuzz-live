const TEAMS = [
  { name: 'Mumbai Mariners', bat: ['Arjun Rao','Kabir Shah','Dev Menon','Rohan Iyer','Sameer Khan','Vik Patil','Nikhil Das','Aman Gill','Yash Jain','Tarun Bose','Irfan Ali'], bowl: ['Aman Gill','Yash Jain','Tarun Bose','Irfan Ali','Vik Patil'] },
  { name: 'Delhi Dynamos', bat: ['Harsh Vohra','Manav Sethi','Ishan Roy','Karan Bedi','Zaid Sheikh','Om Nair','Ritik Saini','Jai Mehra','Pranav Kul','Sunny Dhillon','Farhan Mir'], bowl: ['Jai Mehra','Pranav Kul','Sunny Dhillon','Farhan Mir','Om Nair'] }
];
const RUNS = [0,0,0,1,1,1,1,2,2,3,4,4,6];

// Pure: previous ball (or null) -> next ball, without seq.
function nextBall(prev, rnd = Math.random) {
  let game = 1, innings = 1, s = { runs: 0, wickets: 0, legal: 0, target: null, striker: 0, non: 1, next: 2 };
  if (prev && !prev.end) ({ game, innings, score: s } = prev);
  else if (prev && prev.innings === 1) { game = prev.game; innings = 2; s.target = prev.score.runs + 1; }
  else if (prev) game = prev.game + 1;
  s = { ...s };
  const bat = TEAMS[innings - 1], field = TEAMS[2 - innings];
  const over = Math.floor(s.legal / 6) + 1, ball = (s.legal % 6) + 1;
  const x = rnd(), extra = x < 0.04 ? 'wd' : x < 0.07 ? 'nb' : null;
  const wicket = !extra && rnd() < 0.05;
  const runs = wicket || extra === 'wd' ? 0 : RUNS[Math.floor(rnd() * RUNS.length)];
  const total = runs + (extra ? 1 : 0);
  const batter = bat.bat[s.striker], bowler = field.bowl[(over - 1) % 5];
  s.runs += total;
  if (!extra) s.legal++;
  if (wicket) { s.wickets++; s.striker = s.next++; }
  if (runs % 2) [s.striker, s.non] = [s.non, s.striker];
  const overDone = !extra && s.legal % 6 === 0;
  if (overDone) [s.striker, s.non] = [s.non, s.striker];
  const end = s.legal === 120 || s.wickets === 10 || (s.target !== null && s.runs >= s.target);
  return { type: 'ball', game, innings, over, ball, team: bat.name, batter, bowler, runs, extra, total, wicket, overEnd: overDone || end, end, score: s };
}

// The one over fans may predict: the next one that has not started.
function openOver(last) {
  if (!last) return { game: 1, innings: 1, over: 1 };
  if (last.end || last.over === 20)
    return last.innings === 1 ? { game: last.game, innings: 2, over: 1 } : { game: last.game + 1, innings: 1, over: 1 };
  return { game: last.game, innings: last.innings, over: last.over + 1 };
}
const BUCKETS = ['0-5', '6-10', '11+'];
const points = (pick, runs) => {
  const d = Math.abs(BUCKETS.indexOf(pick) - (runs <= 5 ? 0 : runs <= 10 ? 1 : 2));
  return d === 0 ? 10 : d === 1 ? 3 : 0;
};
const scoreView = b => b && {
  team: b.team, innings: b.innings, runs: b.score.runs, wickets: b.score.wickets,
  overs: `${Math.floor(b.score.legal / 6)}.${b.score.legal % 6}`,
  runRate: b.score.legal ? +(b.score.runs * 6 / b.score.legal).toFixed(2) : 0, target: b.score.target
};
module.exports = { nextBall, openOver, points, scoreView, BUCKETS, TEAMS };
