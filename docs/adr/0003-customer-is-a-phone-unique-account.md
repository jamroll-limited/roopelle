# A Customer is one phone-unique account

Every Customer is an account keyed by a unique Bangladeshi mobile number. A guest checkout creates or reuses that account, so Success rate, Customer tags and Drop-customer lists all hang off one record. We rejected a separate phone-keyed Customer linked to an email login because it keeps two identities to reconcile. This changes the current model, where `User.email` is unique and phone is optional and non-unique: email becomes optional and the storefront sign-in moves to phone.

Employee contact numbers are not Customer sign-in identities. A Customer’s latest order supplies the displayed location before saved addresses. The Orders and Customers screens use the same success rate: delivered (including partial) divided by delivered plus returned. A refusal at the door counts once as returned; rejecting a pending order is not a delivery outcome. Return rate uses all placed orders as its denominator. A missing denominator gives no rate, not zero.
