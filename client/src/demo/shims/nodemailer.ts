export default { createTransport: () => ({ sendMail: async () => { throw new Error('Email is not available in the online demo') } }) }
