import {
  Body,
  Button,
  Column,
  Container,
  Head,
  Heading,
  Html,
  Img,
  Preview,
  Row,
  Section,
  Tailwind,
  Text,
} from "react-email";
import { barebonesBoxedTailwindConfig } from "./theme";
import { BarebonesFonts } from "./theme-fonts";

interface NdaCompletedEmailProps {
  organizationName: string;
  recipientName: string;
  ndaTitle: string;
  reference: string;
  signers: Array<{ name: string; signedAt: string }>;
  viewUrl?: string | null;
  attached: boolean;
  companyName?: string;
}

export function NdaCompletedEmail({
  organizationName,
  recipientName,
  ndaTitle,
  reference,
  signers,
  viewUrl,
  attached,
  companyName = "Inboundr.co",
}: NdaCompletedEmailProps) {
  const orgName = organizationName?.trim() || "";
  const greeting = recipientName?.trim() ? `Hi ${recipientName.trim()},` : "Hi,";
  const ref = reference?.trim();
  const link = viewUrl?.trim();
  const signedBy = (signers ?? []).filter((signer) => signer.name?.trim());

  let delivery: string;
  if (attached && link) {
    delivery = "The signed copy is attached to this email as a PDF. You can also open it online at any time.";
  } else if (attached) {
    delivery = "The signed copy is attached to this email as a PDF.";
  } else if (link) {
    delivery = "Use the button below to view and download the signed copy.";
  } else {
    delivery = orgName
      ? `Contact ${orgName} if you need a copy of the signed document.`
      : "Contact the sender if you need a copy of the signed document.";
  }

  return (
    <Tailwind config={barebonesBoxedTailwindConfig}>
      <Html lang="en">
        <Head>
          <BarebonesFonts />
        </Head>

        <Body className="bg-bg-2 m-0 text-center font-sans">
          <Preview>{`All parties have signed ${ndaTitle}`}</Preview>
          <Container className="mobile:mt-0 mx-auto mt-8 w-full max-w-[640px]">
            <Section>
              <Section className="bg-bg mobile:px-2 px-6 py-4">
                <Section className="mb-3 px-6">
                  <Row>
                    <Column className="w-1/2 py-[7px] align-middle">
                      <Img
                        src="https://inboundr.co/logo-black.png"
                        alt=""
                        width={140}
                        className="block"
                      />
                    </Column>
                    <Column align="right" className="w-1/2 py-[7px] align-middle">
                      <Text className="font-13 m-0 text-right font-sans">
                        <span className="text-fg-3">{companyName}</span>
                      </Text>
                    </Column>
                  </Row>
                </Section>

                <Section className="bg-bg-2 mobile:px-6 mobile:py-12 rounded-[8px] px-[40px] py-[64px] text-center">
                  <Img
                    src="https://inboundr.co/mark-black.png"
                    alt="Logo"
                    width={48}
                    className="mx-auto mb-5 block"
                  />
                  <Heading as="h1" className="font-28 text-fg m-0 font-sans">
                    {ndaTitle} is complete
                  </Heading>
                  <Text className="font-16 text-fg-2 mx-auto mt-6 mb-0 max-w-[420px] text-center font-sans">
                    {greeting} all parties have signed <strong>{ndaTitle}</strong>
                    {ref ? ` (${ref})` : ""}
                    {orgName ? ` from ${orgName}` : ""}.
                  </Text>

                  {signedBy.length > 0 ? (
                    <Section className="mx-auto mt-6 max-w-[420px] rounded-lg bg-bg px-5 py-4 text-left">
                      <Text className="font-13 text-fg m-0 font-sans">
                        <strong>Signed by</strong>
                      </Text>
                      {signedBy.map((signer, index) => (
                        <Text key={index} className="font-13 text-fg-2 mt-3 mb-0 font-sans">
                          {signer.name.trim()}
                          {signer.signedAt?.trim() ? (
                            <>
                              <br />
                              <span className="text-fg-3">{signer.signedAt.trim()}</span>
                            </>
                          ) : null}
                        </Text>
                      ))}
                    </Section>
                  ) : null}

                  <Text className="font-16 text-fg-2 mx-auto mt-6 mb-0 max-w-[420px] text-center font-sans">
                    {delivery}
                  </Text>

                  {link ? (
                    <Section className="mt-8 mb-6 text-center">
                      <Button
                        href={link}
                        className="bg-fg font-16 text-fg-inverted inline-block rounded-lg px-7 py-4 text-center font-sans leading-6"
                      >
                        View Completed Document
                      </Button>
                    </Section>
                  ) : null}

                  <Text
                    className={`font-13 text-fg-3 mx-auto mb-0 max-w-[420px] text-center font-sans ${link ? "mt-0" : "mt-6"}`}
                  >
                    The document includes a certificate of completion with the full audit trail.
                    Keep a copy for your records.
                  </Text>

                  {link ? (
                    <Text className="font-13 text-fg-3 mx-auto mt-8 mb-0 max-w-[420px] text-center font-sans">
                      If the button does not work, copy and paste this URL into your browser:
                      <br />
                      {link}
                    </Text>
                  ) : null}
                </Section>

                <Section className="bg-bg">
                  <Row>
                    <Column className="px-6 py-10 text-center">
                      <Text className="font-13 text-fg-3 mx-auto mt-0 mb-8 max-w-[280px] text-center font-sans">
                        Turn inbound into revenue.
                      </Text>
                      <Text className="font-11 text-fg-3 mt-4 mb-5 text-center font-sans">
                        Second Floor, A-48, Sector-67, Noida, Gautam Buddha Nagar
                        <br />
                        Uttar Pradesh, 201301
                      </Text>
                    </Column>
                  </Row>
                </Section>
              </Section>
            </Section>
          </Container>
        </Body>
      </Html>
    </Tailwind>
  );
}

NdaCompletedEmail.PreviewProps = {
  attached: true,
  ndaTitle: "Mutual Non-Disclosure Agreement",
  organizationName: "Acme",
  recipientName: "Priya Sharma",
  reference: "NDA-2026-0007",
  signers: [
    { name: "Priya Sharma", signedAt: "18 Dec 2026, 8:02 pm UTC" },
    { name: "Rahul Mehta", signedAt: "18 Dec 2026, 9:15 pm UTC" },
  ],
  viewUrl: "https://embed.example.com/sign/3f9c2a7b1e4d",
} satisfies NdaCompletedEmailProps;

export default NdaCompletedEmail;
