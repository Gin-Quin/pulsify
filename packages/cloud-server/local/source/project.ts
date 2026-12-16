/** A project is a directory: lower case, so that no two share one on a case-insensitive disk. */
export const PROJECT = /^[a-z0-9][a-z0-9-]{0,63}$/;
