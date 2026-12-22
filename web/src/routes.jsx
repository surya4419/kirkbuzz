import MatchList from './screens/MatchList.jsx';
import MatchCentre from './screens/MatchCentre.jsx';
import SignIn from './screens/SignIn.jsx';
import SignUp from './screens/SignUp.jsx';
import Profile from './screens/Profile.jsx';
import Admin from './screens/Admin.jsx';
import NotFound from './screens/NotFound.jsx';

const routes = [
  { path: '/', element: <MatchList /> },
  { path: '/matches/:id', element: <MatchCentre /> },
  { path: '/signin', element: <SignIn /> },
  { path: '/signup', element: <SignUp /> },
  { path: '/profile', element: <Profile /> },
  { path: '/admin', element: <Admin /> },
  { path: '*', element: <NotFound /> },
];

export default routes;
