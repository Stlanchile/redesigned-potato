import {createContext, useContext, useEffect, useState} from 'react';

const Catalog = createContext({});

export function InspectionCategories({children}) {
  const [labels, setLabels] = useState({});
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/missions/catalog?mode=exercise', {signal:controller.signal})
      .then(response => response.ok ? response.json() : null)
      .then(data => { if (data?.categories) setLabels(data.categories); })
      .catch(() => {}); // Historical codes remain readable when the catalog is unavailable.
    return () => controller.abort();
  }, []);
  return <Catalog.Provider value={labels}>{children}</Catalog.Provider>;
}

export function useInspectionLabel() {
  const labels = useContext(Catalog);
  return code => Object.hasOwn(labels, code) ? labels[code] : code;
}
