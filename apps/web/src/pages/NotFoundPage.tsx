import { Link } from 'react-router-dom';

export function NotFoundPage() {
  return (
    <div className="mx-auto max-w-md py-24 text-center">
      <p className="text-sm font-semibold text-brand-600">404</p>
      <h1 className="mt-2 text-xl font-semibold text-slate-900">Not found</h1>
      <p className="mt-2 text-sm text-slate-500">This page or record does not exist, or you do not have access to it.</p>
      <Link to="/accounts" className="mt-6 inline-block text-sm font-medium text-brand-700 hover:underline">Go to accounts</Link>
    </div>
  );
}
