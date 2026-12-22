import MatchList from './screens/MatchList.jsx';
import NotFound from './screens/NotFound.jsx';

const routes = [
  { path: '/', element: <MatchList /> },
  { path: '*', element: <NotFound /> },
];

export default routes;
