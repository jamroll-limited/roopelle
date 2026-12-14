# A Customer is one phone-unique account

Every Customer is an account keyed by a unique Bangladeshi mobile number. A guest checkout creates or reuses that account, so Success rate, Customer tags and Drop-customer lists all hang off one record. We rejected a separate phone-keyed Customer linked to an email login because it keeps two identities to reconcile. This changes the current model, where `User.email` is unique and phone is optional and non-unique: email becomes optional and the storefront sign-in moves to phone.
