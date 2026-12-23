import { lazy, Suspense } from 'react';
import StateView from './components/StateView.jsx';
import MatchList from './screens/MatchList.jsx';
import NotFound from './screens/NotFound.jsx';

// The match list is the landing route and NotFound is tiny, so both stay eager. The rest load on demand.
const MatchCentre = lazy(() => import('./screens/MatchCentre.jsx'));
const SignIn = lazy(() => import('./screens/SignIn.jsx'));
const SignUp = lazy(() => import('./screens/SignUp.jsx'));
const Profile = lazy(() => import('./screens/Profile.jsx'));
const Admin = lazy(() => import('./screens/Admin.jsx'));
const Status = lazy(() => import('./screens/Status.jsx'));

const lazyEl = (el) => <Suspense fallback={<StateView kind="loading" />}>{el}</Suspense>;

const routes = [
  { path: '/', element: <MatchList /> },
  { path: '/matches/:id', element: lazyEl(<MatchCentre />) },
  { path: '/signin', element: lazyEl(<SignIn />) },
  { path: '/signup', element: lazyEl(<SignUp />) },
  { path: '/profile', element: lazyEl(<Profile />) },
  { path: '/admin', element: lazyEl(<Admin />) },
  { path: '/status', element: lazyEl(<Status />) },
  { path: '*', element: <NotFound /> },
];

export default routes;
