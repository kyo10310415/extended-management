import { createContext, useContext } from 'react'

export const SessionContext = createContext(null)
export function useIsCrew() { return useContext(SessionContext)?.role === 'crew' }
export function useTutorPortal() { return useContext(SessionContext)?.tutorPortal === true }
export function useReviewFormMode() { return useContext(SessionContext)?.reviewFormMode === true }
