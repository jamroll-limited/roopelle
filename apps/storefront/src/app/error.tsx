'use client';
export default function ErrorPage({ reset }: { reset: () => void }) { return <div className="wrap py-24 text-center"><h1 className="h-page">This page didn’t load</h1><p className="mt-3 mb-8">The problem is on our side. Please try again.</p><button type="button" className="btn" onClick={reset}>Try again</button></div>; }
